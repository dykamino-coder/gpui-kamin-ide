// How Bridge runs a declaration at a fact it has itself (hook-capabilities.ts:
// mode 'bridge'): which declarations of the session's current engine match,
// the common input fields, one execution that never throws, and one chat
// notice per hook and kind of failure. A native declaration never has
// `bridgeHook`, so on an engine with the callback these select nothing.
import { capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'
import type { PtySession } from '../types/pty'
import { hookSessionId } from './hook-context'
import { getHook, listSession, registeredBy } from './registry'
import { dispatchHook } from './dispatcher'
import { flushHookNotices, queueHookExecutionNotice } from './hook-notices'
import { commandLabel } from './http-hook-answer'
import { matcherAccepts } from './tool-names'
import type { HookExecutionResult, HookHandler, HookInputPayload, RegisteredHook } from './types'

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
): Promise<HookExecutionResult> {
  try {
    return await dispatchHook(session.id, hook.id, payload, () => session.ws, session.tokenId, { cwd: session.cwd })
  } catch (error) {
    return { stdout: '', stderr: String(error), exitCode: -1, outcome: 'error', durationMs: 0 }
  }
}

/** Report missing startup files consistently without copying a process dump into chat. */
export function reportMissingStartupFile(
  session: PtySession,
  hook: RegisteredHook | undefined,
  result: HookExecutionResult,
): boolean {
  if (hook?.event !== 'SessionStart' || result.outcome !== 'error' || result.exitCode === 2) return false
  if (
    !/\b(?:MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|ENOENT)\b|no such file or directory|cannot find module/i.test(
      result.stderr,
    )
  )
    return false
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

const SCRIPT = /[^\\/\s"']+\.(?:[cm]?[jt]s|py|sh|ps1|rb|pl|cmd|bat|exe)(?=["'\s]|$)/i

/** The script a hook runs. Its arguments stay out of the chat: they can hold a secret. */
function hookName(handler: HookHandler): string {
  const label = commandLabel(handler)
  const program = label.split(/\s+/).find((word) => word && !/^\w+=/.test(word))
  const name = SCRIPT.exec(label)?.[0] ?? program?.replace(/["']/g, '').split(/[\\/]/).pop()
  return name ? `"${name.slice(0, 80)}"` : `of type ${handler.type}`
}

/** How a hook that gave no decision ended; undefined when nothing is broken (the chat is closing). */
function brokenHow(result: Pick<HookExecutionResult, 'outcome' | 'exitCode' | 'receipt'> & { stderr?: string }) {
  if (result.outcome === 'cancelled') return undefined
  if (result.receipt === 'unacknowledged') return 'gave no answer because the client is not connected'
  if (result.outcome === 'timeout') return 'timed out'
  // The client's own refusal to run a declaration it cannot verify (verify-codex-tool-hook.ts).
  if (result.stderr?.includes('has not been approved in this profile'))
    return 'was not run because it is disabled, changed or not approved on the client'
  return result.exitCode === 0 ? 'gave an invalid answer' : `failed with exit code ${result.exitCode}`
}

/** A tool hook that gave no decision kept a call from going through: say so
 *  once per hook and kind of failure. The process output is not quoted. */
export function noticeStoppedCall(
  session: PtySession,
  hook: RegisteredHook,
  result: Parameters<typeof brokenHow>[0],
): void {
  const how = brokenHow(result)
  if (!how) return
  const effect =
    hook.event === 'PreToolUse' ? 'the tool was not run' : 'the tool ran, but its result was withheld from the model'
  queueHookExecutionNotice(
    session.id,
    hook,
    `${hookName(hook.handler)} ${how}`,
    `${effect}, because this hook must check it`,
  )
  flushHookNotices(session)
}

/** The same for the hooks the client ran on a result itself (`mcp:response` `postHooks`, client input). */
export function noticeClientStoppedCall(session: PtySession, reported: unknown): void {
  const ran = isRecord(reported) && Array.isArray(reported.ran) ? reported.ran.filter(isRecord) : []
  for (const run of ran) {
    const hook = typeof run.hookId === 'string' ? getHook(session.id, run.hookId) : undefined
    if (!hook || !['PostToolUse', 'PostToolUseFailure'].includes(hook.event) || !resultNeedsHook(session, hook))
      continue
    const exitCode = Number(run.exitCode)
    if (!Number.isInteger(exitCode) || exitCode === 2) continue
    if (run.outcome === 'success' && exitCode === 0 && run.invalid !== true) continue
    noticeStoppedCall(session, hook, { outcome: run.outcome as HookExecutionResult['outcome'], exitCode })
  }
}

/** Whether a tool result goes nowhere until `hook` has checked it: the Codex
 *  and Antigravity relays and plugin hooks; Claude's CLI goes on without one. */
export function resultNeedsHook(session: PtySession, hook: RegisteredHook): boolean {
  return !!capabilitiesOf(session.engine)?.hookMark || hook.source.kind === 'plugin'
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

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
