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

import type { Context } from 'hono'
import { warnLog } from '../logging'
import { answerNativePermission } from '../pty/claude-tool-permission'
import { followReportedChat } from '../pty/leave-conversation'
import { isSessionTearingDown } from '../pty/session-core'
import { settleTerminalCommand } from '../pty/terminal-command-receipts'
import { runUserStatusLine, USER_STATUSLINE_EVENT } from '../pty/user-statusline'
import type { PtySession } from '../types/pty'
import { noteHookAsk } from './asked-calls'
import { observeBridgeHook } from './bridge-hook'
import { reportMissingStartupFile } from './bridge-lifecycle'
import { applyDeterministicStatus, isBridgeStatusEvent } from './bridge-status-hooks'
import { noteCliHook } from './cli-activity'
import { ranOnClient } from './client-post-hooks'
import { dispatchWithPostOnce } from './dispatch-post-once'
import { hookCaller } from './hook-caller'
import { BASH_HOME_HEADER } from './hook-environment'
import { commandLabel, HTTP_HOOK_RELAY, httpHookAnswer } from './http-hook-answer'
import { legacyHookAnswer } from './legacy-hook-answer'
import { getHook, listSession } from './registry'
import { bearerOf } from './request-bearer'
import { isProcessContinuityStop, nativeSessionEnd } from './session-end'
import type { HookInputPayload } from './types'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

/** The envelope of a command that ended well with this output. */
const succeeded = (stdout: string) => ({
  result: { stdout, stderr: '', exitCode: 0, outcome: 'success', durationMs: 0 },
})
const asOutput = (answer: object | undefined) => succeeded(answer ? JSON.stringify(answer) : '')

/** Bridge's own answer, in the form the caller of the hook reads. */
function ownAnswer(c: Context, relay: string | undefined, output?: object): Response {
  if (relay === 'command') return c.json(asOutput(output), 200)
  if (relay === HTTP_HOOK_RELAY) return c.json(output ?? {}, 200)
  return c.json({ continue: true, suppressOutput: true, ...output }, 200)
}

/** SessionStart names the conversation the CLI runs. */
async function noteSessionStart(
  c: Context,
  session: PtySession,
  payload: HookInputPayload,
  relay: string | undefined,
): Promise<void> {
  // Independent of the session's status, and of whether a client is attached.
  await followReportedChat(session, payload.source, payload.session_id)
  // The same report completes the /resume, /clear or /compact that caused it.
  // Arrival time cannot distinguish a buffered hook of an earlier command
  // from a second request for the same native conversation.
  const emittedAt = Number(c.req.header('X-Bridge-Hook-Emitted-At'))
  if (relay === 'command' && Number.isFinite(emittedAt) && emittedAt > 0 && emittedAt <= Date.now())
    settleTerminalCommand(session, payload.source, payload.session_id, emittedAt)
}

export async function answerCliHook(c: Context<object, '/api/hooks/:sessionId/:event/:hookId'>): Promise<Response> {
  const { sessionId: named, hookId, event } = c.req.param()

  // Auth: same bearer token as MCP for this session.
  const token = bearerOf(c)
  const session = hookCaller(named, token)
  if (!session) {
    warnLog('Hook webhook for unknown session', { sessionId: named, hookId })
    return c.json({ error: 'Unknown session' }, 404)
  }
  if (!token || token !== session.mcpToken) return c.json({ error: 'Unauthorized' }, 401)

  // An exiting session answers exactly one thing: its own SessionEnd. Auth is
  // unchanged (still this session's mcpToken) — the window is only about which
  // work is still accepted, and everything else would run against a CLI that
  // is already gone.
  if (isSessionTearingDown(session.id) && event !== 'SessionEnd')
    return c.json({ error: 'Session is shutting down' }, 409)

  let payload: HookInputPayload
  try {
    payload = (await c.req.json()) as HookInputPayload
  } catch {
    return c.json({ error: 'Invalid JSON' }, 400)
  }
  // The user's status line: the same route and credential, nothing of a hook.
  if (event === USER_STATUSLINE_EVENT)
    return c.json(succeeded(await runUserStatusLine(session, isRecord(payload) ? payload : {})), 200)

  noteCliHook(session, event, payload)
  // An engine with its own hook protocol (driver-set adapter): same route,
  // same session credential, same command-relay envelope; its driver owns
  // the event semantics. Claude's registry, status and dispatch below stay
  // Claude Code's.
  if (session.nativeHooks) {
    if (!isRecord(payload)) return c.json({ error: 'Invalid hook payload' }, 400)
    try {
      return c.json(asOutput(await session.nativeHooks(event, payload, c.req.raw.signal)), 200)
    } catch {
      return c.json({ error: 'Hook rejected' }, 500)
    }
  }
  return answerClaudeHook(c, session, event, hookId, payload)
}

async function answerClaudeHook(
  c: Context,
  session: PtySession,
  event: string,
  hookId: string,
  payload: HookInputPayload,
): Promise<Response> {
  const relay = c.req.header('X-Bridge-Hook-Relay')
  // Hibernation and in-conversation restarts stop the CLI process, not the
  // user's session: acknowledge Claude's SIGHUP SessionEnd relay immediately
  // without running user hooks or clobbering prompt state. Engine switches
  // are NOT continuity stops and still run SessionEnd for the leaving engine.
  if (event === 'SessionEnd' && isProcessContinuityStop(session)) return ownAnswer(c, relay)
  if (event === 'SessionStart') await noteSessionStart(c, session, payload, relay)

  const registered = listSession(session.id).find((hook) => hook.id === hookId)
  const own = registered?.source.kind === 'bridge' ? registered : undefined
  // The permission or plan card in the chat answers Claude's native permission
  // request (claude-tool-permission.ts).
  if (own && event === 'PermissionRequest' && relay === 'command')
    return c.json(asOutput(await answerNativePermission(session, payload, c.req.raw.signal)), 200)
  // The FIRING of these CLI lifecycle events is the authoritative session status
  // (vs scraping OSC spinner glyphs). Set before any dispatch — idempotent even
  // if the user also has a hook for the same event, which still dispatches.
  if (isBridgeStatusEvent(event)) {
    applyDeterministicStatus(session, event, payload)
    if (own)
      return ownAnswer(
        c,
        relay,
        observeBridgeHook(session, own, event, payload, relay === 'command' || relay === HTTP_HOOK_RELAY),
      )
  }

  // CLI runs in a synthetic container directory; local hooks must receive
  // the real client project cwd both as process cwd and in their stdin JSON.
  // A session without a client folder has no such directory: the container
  // path means nothing on the client, so the client picks the directory.
  if (session.cwd) payload.cwd = session.cwd
  else if (getHook(session.id, hookId)?.effectiveHost === 'local') delete payload.cwd
  // A running session passes a reader, so a hook that arrives while the
  // client reconnects waits for the new socket. A session that is shutting
  // down has no client to wait for.
  const run = async () =>
    ranOnClient(session.id, hookId, payload) ??
    dispatchWithPostOnce(session.id, hookId, payload, () => session.ws ?? null, session.tokenId, {
      // Relative file arguments execute in the client home when the tab has
      // no folder. The CLI's synthetic cwd is not their resolution root.
      cwd: session.cwd || session.host?.home,
      home: session.host?.home,
      bashHome: c.req.header(BASH_HOME_HEADER),
    })
  const result = await (event === 'SessionEnd' ? nativeSessionEnd(session, hookId, run, payload.reason) : run())
  const hook = getHook(session.id, hookId)
  if (event === 'SessionStart') reportMissingStartupFile(session, hook, result)
  noteHookAsk(session, hookId, event, payload, result)
  c.header('X-Bridge-Hook-Exit-Code', String(result.exitCode))
  if (relay === 'command') return c.json({ result }, 200)
  if (relay === HTTP_HOOK_RELAY) {
    const answer = httpHookAnswer(event, result, hook ? commandLabel(hook.handler) : '')
    return c.body(answer.body, answer.status as 200, { 'Content-Type': 'application/json' })
  }
  return c.json(legacyHookAnswer(result), 200)
}
