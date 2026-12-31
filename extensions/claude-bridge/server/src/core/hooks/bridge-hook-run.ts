// How Bridge runs a declaration at a fact it has itself (hook-capabilities.ts:
// mode 'bridge'): which declarations of the session's current engine match,
// the common input fields, one execution that never throws, and one chat
// notice per hook and kind of failure. A native declaration never has
// `bridgeHook`, so on an engine with the callback these select nothing.
import type { PtySession } from '../types/pty'
import { isRecord } from '../utils/is-record'
import { hookSessionId } from './hook-context'
import { listSession, registeredBy } from './registry'
import { callHook } from './background-hooks'
import { flushHookNotices, queueHookExecutionNotice } from './hook-notices'
import { matcherAccepts } from './tool-names'
import type { HookExecutionResult, HookInputPayload, RegisteredHook } from './types'

/** The session's Bridge-run declarations of `event` whose matcher accepts `value`. */
export function bridgeHooks(session: PtySession, event: string, value: string): RegisteredHook[] {
  return listSession(session.id).filter(
    (hook) =>
      hook.bridgeHook && hook.event === event && registeredBy(session, hook) && matcherAccepts(hook.matcher, value),
  )
}

/** `reported`: the session id the engine's own hook callback names. */
export function basePayload(session: PtySession, event: string, reported?: unknown): HookInputPayload {
  return { hook_event_name: event, session_id: hookSessionId(session, reported), cwd: session.cwd }
}

export async function runBridgeHook(
  session: PtySession,
  hook: RegisteredHook,
  payload: HookInputPayload,
  timeoutMs?: number,
): Promise<HookExecutionResult> {
  try {
    return await callHook(
      session.id,
      hook.id,
      payload,
      () => session.ws,
      session.tokenId,
      { cwd: session.cwd },
      { timeoutMs },
    )
  } catch (error) {
    return { stdout: '', stderr: String(error), exitCode: -1, outcome: 'error', durationMs: 0 }
  }
}

/** A line in which a program or a shell says itself that a file is missing. Node
 *  also prints the line of the script that failed, and a script may name ENOENT. */
const SAYS_MISSING = new RegExp(
  [
    String.raw`^\s*(?:Uncaught )?\w*Error(?: \[\w+\])?: .*(?:\bENOENT\b|no such file or directory|cannot find (?:module|package))`,
    String.raw`^\s*code: '(?:(?:ERR_)?MODULE_NOT_FOUND|ENOENT)'`,
    String.raw`\bspawn \S.* ENOENT\s*$`,
    String.raw`[:\]] no such file or directory\s*$`,
  ].join('|'),
  'im',
)

/** Report missing startup files consistently without copying a process dump into chat. */
export function reportMissingStartupFile(
  session: PtySession,
  hook: RegisteredHook | undefined,
  result: HookExecutionResult,
): boolean {
  if (hook?.event !== 'SessionStart' || result.outcome !== 'error' || result.exitCode === 2) return false
  if (!SAYS_MISSING.test(result.stderr)) return false
  queueHookExecutionNotice(
    session.id,
    hook,
    'failed (error)',
    'A startup file or dependency was not found. Check the hook log for details',
  )
  flushHookNotices(session)
  return true
}

/** One notice per hook and kind of failure, flushed to the chat. */
export function noticeHookFailure(session: PtySession, hook: RegisteredHook, result: HookExecutionResult): void {
  if (result.outcome === 'success' && result.exitCode === 0) return
  if (reportMissingStartupFile(session, hook, result)) return
  const unknown = result.receipt === 'unacknowledged'
  queueHookExecutionNotice(
    session.id,
    hook,
    unknown ? 'gave no execution receipt' : `failed (${result.outcome})`,
    unknown ? '' : `exit ${result.exitCode} ${result.stderr || result.stdout}`,
  )
  flushHookNotices(session)
}

/** The hook's JSON output: the transport's parsed one, or its stdout. */
export function hookJsonOutput(result: HookExecutionResult): Record<string, unknown> | null {
  if (result.jsonOutput) return result.jsonOutput
  try {
    const parsed: unknown = JSON.parse(result.stdout)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}
