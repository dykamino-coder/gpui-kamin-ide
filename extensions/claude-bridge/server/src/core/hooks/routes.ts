// Endpoint that the container-side command relay POSTs to when a rewritten
// local hook fires.
// URL shape: POST /api/hooks/:sessionId/:event/:hookId
// Auth: Bearer token (same as MCP token for the session).
//
// Command relay flow:
//   1. CLI runs an exec-form Node command which forwards its stdin JSON
//   2. We look up the hook in the registry and dispatch (local/server/http)
//   3. We return the exact stdout/stderr/exitCode envelope. The relay writes
//      those streams and exits identically, so Claude Code remains the single
//      authority for event-specific command-hook semantics.
// Native http flow (`X-Bridge-Hook-Relay: http`, per-tool events only): the
// CLI posts the hook input itself, and the answer is the http-hook body with
// the same effect as the command's exit code (see http-hook-answer.ts).
// Legacy HTTP sessions are still translated below until they are restarted.

import { observeClaudePermission } from '../pty/claude-permissions'
import { Hono } from 'hono'
import { dispatchHook } from './dispatcher'
import { commandLabel, HTTP_HOOK_RELAY, httpHookAnswer } from './http-hook-answer'
import { getSession } from '../pty/session-manager'
import { isSessionTearingDown } from '../pty/session-core'
import { isProcessContinuityStop, nativeSessionEnd, observeSessionEndFired } from './session-end'
import { settleTerminalCommand } from '../pty/terminal-command-receipts'
import type { HookInputPayload } from './types'
import { warnLog } from '../logging'
import { readRecentExecutions, clearLog } from './audit-log'
import { getHook, listSession } from './registry'
import { HOOK_LIBRARY } from './library'
import { emitBridgeEvent } from './bridge-emitter'
import { applyDeterministicStatus, isBridgeStatusEvent } from './bridge-status-hooks'
import { runUserStatusLine, USER_STATUSLINE_EVENT } from '../pty/user-statusline'
import { peekInstructionUpdate } from '../pty/instruction-note'
import { BRIDGE_HOOK_EVENTS, type BridgeHookEvent } from './types'
import { resolveToken } from '../auth/tokens'
import type { ResolvedToken } from '../auth/tokens'
import { getAllSessions } from '../pty/session-core'
import { BASH_HOME_HEADER } from './hook-environment'
import { endNativePlanApproval } from '../pty/claude-plan-approval'
import { answerNativePermission, endNativePermissions } from '../pty/claude-tool-permission'

async function resolveCaller(c: import('hono').Context): Promise<ResolvedToken | null> {
  const auth = c.req.header('Authorization') || ''
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : ''
  return token ? resolveToken(token) : null
}

export function findOwnedLiveSession<T extends { tokenId: string; ws?: unknown }>(
  sessions: readonly T[],
  tokenId: string,
): T | undefined {
  return sessions.find((session) => Boolean(session.ws) && session.tokenId === tokenId)
}

export function createHooksRoutes(): Hono {
  const app = new Hono()

  // Auth gate for the management/UI endpoints below. The CLI webhook
  // (`/:sessionId/:event/:hookId`) authenticates with the per-session
  // mcpToken and is intentionally NOT covered here. Everything else —
  // /test (spawns bash), /emit (fires host command hooks), /library, /log,
  // /merged, /active — requires a valid API token. These used to be wide
  // open: an unauthenticated caller could run arbitrary server-side shell.
  const requireApiToken = async (c: import('hono').Context, next: import('hono').Next): Promise<Response | void> => {
    if (!(await resolveCaller(c))) {
      return c.json({ error: 'Unauthorized' }, 401)
    }
    return next()
  }
  app.use('/api/hooks/library', requireApiToken)
  app.use('/api/hooks/log', requireApiToken)
  app.use('/api/hooks/log/clear', requireApiToken)
  app.use('/api/hooks/emit/*', requireApiToken)
  app.use('/api/hooks/test', requireApiToken)
  app.use('/api/hooks/merged', requireApiToken)
  app.use('/api/hooks/active/*', requireApiToken)

  app.post('/api/hooks/:sessionId/:event/:hookId', async (c) => {
    const { sessionId, hookId } = c.req.param()

    // Auth: same bearer token as MCP for this session.
    const auth = c.req.header('Authorization') || ''
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : ''
    const session = getSession(sessionId)
    if (!session) {
      warnLog('Hook webhook for unknown session', { sessionId, hookId })
      return c.json({ error: 'Unknown session' }, 404)
    }
    if (!token || token !== session.mcpToken) {
      return c.json({ error: 'Unauthorized' }, 401)
    }

    // An exiting session answers exactly one thing: its own SessionEnd. Auth is
    // unchanged (still this session's mcpToken) — the window is only about which
    // work is still accepted, and everything else would run against a CLI that
    // is already gone.
    const requestedEvent = c.req.param('event')
    if (isSessionTearingDown(sessionId) && requestedEvent !== 'SessionEnd') {
      return c.json({ error: 'Session is shutting down' }, 409)
    }

    let payload: HookInputPayload
    try {
      payload = (await c.req.json()) as HookInputPayload
    } catch {
      return c.json({ error: 'Invalid JSON' }, 400)
    }
    // The user's status line: the same route and credential, nothing of a hook.
    if (c.req.param('event') === USER_STATUSLINE_EVENT) {
      const snapshot = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {}
      const stdout = await runUserStatusLine(session, snapshot as Record<string, unknown>)
      return c.json({ result: { stdout, stderr: '', exitCode: 0, outcome: 'success', durationMs: 0 } }, 200)
    }
    // The CLI writes its transcript around every lifecycle hook: look now
    // rather than on the next discovery poll (new chats) or a missed fs event.
    session.jsonlWatcher?.poke?.()
    // An engine with its own hook protocol (driver-set adapter): same route,
    // same session credential, same command-relay envelope; its driver owns
    // the event semantics. Claude's registry, status and dispatch below stay
    // Claude Code's.
    if (session.nativeHooks) {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload))
        return c.json({ error: 'Invalid hook payload' }, 400)
      let answer: object | undefined
      try {
        answer = await session.nativeHooks(requestedEvent, payload as Record<string, unknown>)
      } catch {
        return c.json({ error: 'Hook rejected' }, 500)
      }
      const stdout = answer ? JSON.stringify(answer) : ''
      return c.json({ result: { stdout, stderr: '', exitCode: 0, outcome: 'success', durationMs: 0 } }, 200)
    }
    const relayKind = c.req.header('X-Bridge-Hook-Relay')
    const commandRelay = relayKind === 'command'
    const httpRelay = relayKind === HTTP_HOOK_RELAY

    // Hibernation and in-conversation restarts stop the CLI process, not the
    // user's session: acknowledge Claude's SIGHUP SessionEnd relay immediately
    // without running user hooks or clobbering prompt state. Engine switches
    // are NOT continuity stops and still run SessionEnd for the leaving engine.
    if (requestedEvent === 'SessionEnd' && isProcessContinuityStop(session)) {
      if (commandRelay) {
        return c.json({ result: { stdout: '', stderr: '', exitCode: 0, outcome: 'success', durationMs: 0 } }, 200)
      }
      if (httpRelay) return c.json({}, 200)
      return c.json({ continue: true, suppressOutput: true }, 200)
    }

    // Deterministic session status: the FIRING of these CLI lifecycle events is
    // the authoritative signal (vs scraping OSC spinner glyphs). Emit before any
    // dispatch — idempotent even if the user also has a hook for the same event.
    const event = requestedEvent
    // An inline /resume writes nothing to the resumed transcript; this hook is
    // the CLI's only report of the new identity. Independent of status
    // precedence below, and of whether a client is attached.
    if (event === 'SessionStart' && payload.source === 'resume' && !session.conversation)
      session.jsonlWatcher?.adoptResumedTranscript?.(String(payload.session_id ?? ''))
    // The same report completes the /resume, /clear or /compact that caused it.
    if (event === 'SessionStart') {
      // Arrival time cannot distinguish a buffered hook of an earlier command
      // from a second request for the same native conversation.
      const emittedAt = Number(c.req.header('X-Bridge-Hook-Emitted-At'))
      if (commandRelay && Number.isFinite(emittedAt) && emittedAt > 0 && emittedAt <= Date.now())
        settleTerminalCommand(session, payload.source, payload.session_id, emittedAt)
    }
    // Bridge's own permission hook: the permission or plan card in the chat
    // answers Claude's native permission request (claude-tool-permission.ts).
    if (
      event === 'PermissionRequest' &&
      commandRelay &&
      listSession(sessionId).find((h) => h.id === hookId)?.source.kind === 'bridge'
    ) {
      const answer = await answerNativePermission(session, payload, c.req.raw.signal)
      return c.json(
        {
          result: {
            stdout: answer ? JSON.stringify(answer) : '',
            stderr: '',
            exitCode: 0,
            outcome: 'success',
            durationMs: 0,
          },
        },
        200,
      )
    }
    if (isBridgeStatusEvent(event)) {
      applyDeterministicStatus(session, event, payload)
      // Our own no-op status hook has nothing to run — skip the dispatch (and
      // its shell spawn). A user's real hook for the same event still dispatches.
      const reg = listSession(sessionId).find((h) => h.id === hookId)
      if (reg?.source.kind === 'bridge') {
        // The CLI runs every SessionEnd matcher together: this call proves the
        // user's SessionEnd hooks were started (session-end.ts).
        if (event === 'SessionEnd') observeSessionEndFired(session, payload.reason)
        // A finished turn waits for no plan approval or tool permission any more.
        if (event === 'Stop' && reg.event === event && !payload.agent_id) {
          endNativePlanApproval(session)
          endNativePermissions(session)
        }
        if (reg.event === event && payload.hook_event_name === event && (commandRelay || httpRelay))
          observeClaudePermission(session, payload)
        // Bridge's own prompt hook carries what this turn owes the model from
        // Bridge: the CLI adds it as hook context, its channel for system text.
        const update =
          event === 'UserPromptSubmit' && reg.event === event
            ? peekInstructionUpdate(session, typeof payload.prompt === 'string' ? payload.prompt : '')
            : null
        const output = update
          ? { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: update.text } }
          : undefined
        update?.accepted()
        if (commandRelay) {
          return c.json(
            {
              result: {
                stdout: output ? JSON.stringify(output) : '',
                stderr: '',
                exitCode: 0,
                outcome: 'success',
                durationMs: 0,
              },
            },
            200,
          )
        }
        if (httpRelay) return c.json(output ?? {}, 200)
        return c.json({ continue: true, suppressOutput: true, ...output }, 200)
      }
    }

    // CLI runs in a synthetic container directory; local hooks must receive
    // the real client project cwd both as process cwd and in their stdin JSON.
    // A session without a client folder has no such directory: the container
    // path means nothing on the client, so the client picks the directory.
    if (session.cwd) payload.cwd = session.cwd
    else if (getHook(sessionId, hookId)?.effectiveHost === 'local') delete payload.cwd
    // A running session passes a reader, so a hook that arrives while the
    // client reconnects waits for the new socket. A session that is shutting
    // down has no client to wait for.
    const run = () =>
      dispatchHook(sessionId, hookId, payload, () => session.ws ?? null, session.tokenId, {
        // Relative file arguments execute in the client home when the tab has
        // no folder. The CLI's synthetic cwd is not their resolution root.
        cwd: session.cwd || session.host?.home,
        home: session.host?.home,
        bashHome: c.req.header(BASH_HOME_HEADER),
      })
    const result = await (event === 'SessionEnd' ? nativeSessionEnd(session, hookId, run, payload.reason) : run())
    c.header('X-Bridge-Hook-Exit-Code', String(result.exitCode))

    // The SessionEnd this window was held open for has been served, so close it
    // instead of waiting out the timeout. Idempotent: a duplicate callback finds
    // the window already finalized and the session already gone. A SessionEnd
    // from a running CLI (`/clear`, `/resume`) opens no window and ends nothing.

    if (commandRelay) {
      return c.json({ result }, 200)
    }
    if (httpRelay) {
      const reg = getHook(sessionId, hookId)
      const answer = httpHookAnswer(event, result, reg ? commandLabel(reg.handler) : '')
      return c.body(answer.body, answer.status as 200, { 'Content-Type': 'application/json' })
    }

    // Legacy HTTP-hook compatibility for sessions created before this fix.
    // CLI accepts:
    //   - non-2xx HTTP                                 → treated as hook error
    //   - 2xx with JSON body matching HookOutput shape → parsed & applied
    //   - 2xx with plain text                          → printed as systemMessage
    if (result.exitCode === 2) {
      // Exit 2 must win over stdout JSON, matching native command hooks.
      return c.json(
        {
          continue: false,
          stopReason: result.stderr || result.stdout || 'Hook blocked',
          decision: 'block',
        },
        200,
      )
    }
    if (result.jsonOutput) {
      // Hook returned structured JSON on exit 0 — pass through unchanged.
      return c.json(result.jsonOutput, 200)
    }
    if (result.outcome === 'success') {
      // Plain text stdout — surface as systemMessage if non-empty.
      return c.json(
        {
          continue: true,
          suppressOutput: !result.stdout,
          systemMessage: result.stdout || undefined,
        },
        200,
      )
    }
    // Error / timeout / cancelled
    return c.json(
      {
        continue: true,
        systemMessage: `Hook error (${result.outcome}): ${result.stderr || result.stdout}`,
      },
      200,
    )
  })

  // ── Read-only management endpoints (UI consumes these) ───────
  // Library templates — static catalog the UI Library tab renders.
  app.get('/api/hooks/library', (c) => {
    return c.json({ templates: HOOK_LIBRARY })
  })

  // Recent executions — audit log entries newest-first.
  app.get('/api/hooks/log', async (c) => {
    const limit = Math.max(1, Math.min(1000, parseInt(c.req.query('limit') ?? '200', 10) || 200))
    const caller = await resolveCaller(c)
    if (!caller) return c.json({ error: 'Unauthorized' }, 401)
    return c.json({ entries: await readRecentExecutions(limit, caller.tokenId) })
  })

  // Fire a bridge-emit event (any of the 7 custom events). Used both by
  // bridge-internal code and by the VSIX host when it wants to notify
  // renderer-side handlers that something happened in the local environment
  // (auto-update found, plugin installed, etc).
  app.post('/api/hooks/emit/:event', async (c) => {
    const event = c.req.param('event')
    if (!(BRIDGE_HOOK_EVENTS as readonly string[]).includes(event)) {
      return c.json({ ok: false, error: `Unknown bridge event: ${event}` }, 400)
    }
    let payload: Record<string, unknown> = {}
    try {
      payload = await c.req.json()
    } catch {
      /* allow empty body */
    }
    const caller = await resolveCaller(c)
    if (!caller) return c.json({ error: 'Unauthorized' }, 401)
    const ownedSessionIds = getAllSessions()
      .filter((session) => session.tokenId === caller.tokenId)
      .map((session) => session.id)
    const requestedSessionId = typeof payload.sessionId === 'string' ? payload.sessionId : undefined
    if (requestedSessionId && !ownedSessionIds.includes(requestedSessionId)) {
      return c.json({ ok: false, error: 'Session not found' }, 404)
    }
    const targets = requestedSessionId ? [requestedSessionId] : ownedSessionIds
    await Promise.all(targets.map((sessionId) => emitBridgeEvent(event as BridgeHookEvent, { ...payload, sessionId })))
    return c.json({ ok: true })
  })

  app.post('/api/hooks/log/clear', async (c) => {
    const caller = await resolveCaller(c)
    if (!caller) return c.json({ error: 'Unauthorized' }, 401)
    await clearLog(caller.tokenId)
    return c.json({ ok: true })
  })

  // Test-run a draft hook with optional mock payload. Bypasses the
  // session registry — spawns a one-shot dispatch matching the same
  // behaviour the real hook would have when fired from CLI.
  app.post('/api/hooks/test', async (c) => {
    let draft: {
      event: string
      matcher?: string
      handler: import('./types').HookHandler
      mockPayload?: Record<string, unknown>
    }
    try {
      draft = await c.req.json()
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON' }, 400)
    }
    if (!draft?.handler || !draft.event) return c.json({ ok: false, error: 'event and handler required' }, 400)

    const { dispatchHook: _ } = await import('./dispatcher')
    void _
    const { registerSessionHooks, clearSession } = await import('./registry')
    const { dispatchHook } = await import('./dispatcher')

    // Allocate a throwaway session id for the registry
    const fakeSessionId = `__test__${Date.now()}`
    try {
      const fakeHooks = {
        [draft.event]: [{ matcher: draft.matcher, hooks: [draft.handler] }],
      } as import('./types').HookSettings
      // A draft comes from the client's hook editor and is saved into the
      // client's settings: it is a client hook, run where it will run later.
      const reg = registerSessionHooks(fakeSessionId, fakeHooks, { kind: 'user', client: true })
      const registered = Array.from(reg.values())[0]
      const hookId = registered?.id
      if (!hookId) return c.json({ ok: false, error: 'Failed to register draft' }, 500)

      const payload: import('./types').HookInputPayload = {
        hook_event_name: draft.event,
        session_id: fakeSessionId,
        ...(draft.mockPayload ?? {}),
      }
      // The host the dispatcher uses for this registration.
      const effective = registered.effectiveHost
      // Local hooks need an active session WS — for tests we fall back to
      // server-side dispatch when no session is around.
      let ws: import('ws').WebSocket | null = null
      const caller = await resolveCaller(c)
      const sessionsArr = Array.from((await import('../pty/session-core')).sessions.values())
      // Never borrow an arbitrary live WebSocket: that would execute the
      // caller's draft command on another tenant's client host. The auth
      // middleware guarantees `caller`, and ownership is still checked here
      // at the exact session-selection sink.
      const live = caller ? findOwnedLiveSession(sessionsArr, caller.tokenId) : undefined
      if (live && effective === 'local') ws = live.ws ?? null

      const result = await dispatchHook(fakeSessionId, hookId, payload, ws, caller?.tokenId)
      return c.json({ ok: true, result, effectiveHost: effective })
    } finally {
      clearSession(fakeSessionId)
    }
  })

  // Merged view of all 3 sources (user-global + project + plugins) with the
  // matcher → source mapping. UI Active tab renders this so users see
  // hooks coming from plugins / projects, not just user-global.
  app.get('/api/hooks/merged', async (c) => {
    const cwd = c.req.query('cwd') || undefined
    const { mergeAllHooks } = await import('./source-merger')
    const merged = mergeAllHooks(cwd)
    // Convert sourceByMatcher Map to a parallel array indexed the same way
    // the hooks object iterates so the renderer can reconstruct it.
    const flat: Array<{
      event: string
      matcherIdx: number
      matcher?: string
      handler: import('./types').HookHandler
      source: import('./types').HookSource
    }> = []
    for (const [event, matchers] of Object.entries(merged.hooks)) {
      if (!Array.isArray(matchers)) continue
      matchers.forEach((m, mi) => {
        const source = merged.sourceByMatcher.get(m) ?? { kind: 'user' as const }
        m.hooks.forEach((h) => {
          flat.push({ event, matcherIdx: mi, matcher: m.matcher, handler: h, source })
        })
      })
    }
    return c.json({ hooks: flat })
  })

  // Active hooks for a specific session (what's registered now via the
  // session's settings.json). UI uses this to render the Active tab.
  app.get('/api/hooks/active/:sessionId', async (c) => {
    const sessionId = c.req.param('sessionId')
    const caller = await resolveCaller(c)
    if (!caller) return c.json({ error: 'Unauthorized' }, 401)
    const session = getSession(sessionId)
    if (!session || session.tokenId !== caller.tokenId) return c.json({ error: 'Session not found' }, 404)
    const hooks = listSession(sessionId).map((h) => ({
      id: h.id,
      event: h.event,
      matcher: h.matcher,
      handler: h.handler,
      source: h.source,
      effectiveHost: h.effectiveHost,
    }))
    return c.json({ hooks })
  })

  return app
}
