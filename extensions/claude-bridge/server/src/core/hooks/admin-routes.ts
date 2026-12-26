// The hooks UI and the host: catalog, audit log, a test run, what is active.
import { Hono, type Context, type Next } from 'hono'
import type { WebSocket } from 'ws'
import { resolveToken, type ResolvedToken } from '../auth/tokens'
import { getAllSessions } from '../pty/session-core'
import { getSession } from '../pty/session-manager'
import { clearLog, readRecentExecutions } from './audit-log'
import { emitBridgeEvent } from './bridge-emitter'
import { dispatchHook } from './dispatcher'
import { HOOK_LIBRARY } from './library'
import { clearSession, listSession, registerSessionHooks } from './registry'
import { bearerOf } from './request-bearer'
import { mergeServerHooks } from './source-merger'
import {
  BRIDGE_HOOK_EVENTS,
  type BridgeHookEvent,
  type HookHandler,
  type HookInputPayload,
  type HookSettings,
  type HookSource,
} from './types'

async function resolveCaller(c: Context): Promise<ResolvedToken | null> {
  const token = bearerOf(c)
  return token ? resolveToken(token) : null
}

export function findOwnedLiveSession<T extends { tokenId: string; ws?: unknown }>(
  sessions: readonly T[],
  tokenId: string,
): T | undefined {
  return sessions.find((session) => Boolean(session.ws) && session.tokenId === tokenId)
}

export function addHookAdminRoutes(app: Hono): void {
  // Auth gate for the management/UI endpoints below. The CLI webhook
  // (`/:sessionId/:event/:hookId`) authenticates with the per-session
  // mcpToken and is intentionally NOT covered here. Everything else —
  // /test (spawns bash), /emit (fires host command hooks), /library, /log,
  // /merged, /active — requires a valid API token. These used to be wide
  // open: an unauthenticated caller could run arbitrary server-side shell.
  const requireApiToken = async (c: Context, next: Next): Promise<Response | void> => {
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
      handler: HookHandler
      mockPayload?: Record<string, unknown>
    }
    try {
      draft = await c.req.json()
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON' }, 400)
    }
    if (!draft?.handler || !draft.event) return c.json({ ok: false, error: 'event and handler required' }, 400)

    // Allocate a throwaway session id for the registry
    const fakeSessionId = `__test__${Date.now()}`
    try {
      const fakeHooks = {
        [draft.event]: [{ matcher: draft.matcher, hooks: [draft.handler] }],
      } as HookSettings
      // A draft comes from the client's hook editor and is saved into the
      // client's settings: it is a client hook, run where it will run later.
      const reg = registerSessionHooks(fakeSessionId, fakeHooks, { kind: 'user', client: true })
      const registered = Array.from(reg.values())[0]
      const hookId = registered?.id
      if (!hookId) return c.json({ ok: false, error: 'Failed to register draft' }, 500)

      const payload: HookInputPayload = {
        hook_event_name: draft.event,
        session_id: fakeSessionId,
        ...(draft.mockPayload ?? {}),
      }
      // The host the dispatcher uses for this registration.
      const effective = registered.effectiveHost
      // Local hooks need an active session WS — for tests we fall back to
      // server-side dispatch when no session is around.
      let ws: WebSocket | null = null
      const caller = await resolveCaller(c)
      const sessionsArr = getAllSessions()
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
    const merged = mergeServerHooks(cwd)
    // Convert sourceByMatcher Map to a parallel array indexed the same way
    // the hooks object iterates so the renderer can reconstruct it.
    const flat: Array<{
      event: string
      matcherIdx: number
      matcher?: string
      handler: HookHandler
      source: HookSource
    }> = []
    for (const [event, matchers] of Object.entries(merged.hooks)) {
      if (!Array.isArray(matchers)) continue
      matchers.forEach((m, mi) => {
        const source = merged.sourceByMatcher.get(m) ?? { kind: 'user' as const }
        for (const h of m.hooks) flat.push({ event, matcherIdx: mi, matcher: m.matcher, handler: h, source })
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
    const present = listSession(sessionId).filter((h) => !h.retired)
    const hooks = present.map(({ id, event, matcher, handler, source, effectiveHost }) => {
      return { id, event, matcher, handler, source, effectiveHost }
    })
    return c.json({ hooks })
  })
}
