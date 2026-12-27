// A tool hook that gave no decision (crash, timeout, unreadable answer) keeps
// the call from going through on every engine that relays its hooks. Without a
// word in the chat the tool just looks broken, so the chat names the hook.
// The engine relays import this file: it must not reach the session core.
import { randomUUID } from 'node:crypto'
import { capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'
import type { PostHookRun } from '@kamin/bridge-contracts/hook-decision'
import type { PtySession } from '../types/pty'
import { flushHookNotices, queueHookExecutionNotice } from './hook-notices'
import { commandLabel } from './http-hook-answer'
import { getHook } from './registry'
import type { HookExecutionResult, HookHandler, RegisteredHook } from './types'
const SCRIPT = /[^\\/\s"']+\.(?:[cm]?[jt]s|py|sh|ps1|rb|pl|cmd|bat|exe)(?=["'\s]|$)/i

/** The script a hook runs. Its arguments stay out of the chat: they can hold a secret. */
export function hookName(handler: HookHandler): string {
  const label = commandLabel(handler)
  const program = label.split(/\s+/).find((word) => word && !/^\w+=/.test(word))
  const name = SCRIPT.exec(label)?.[0] ?? program?.replace(/["']/g, '').split(/[\\/]/).pop()
  return name ? `"${name.slice(0, 80)}"` : `of type ${handler.type}`
}

/** How a hook that gave no decision ended; undefined when nothing is broken (the chat is closing). */
export function brokenHow(result: Pick<HookExecutionResult, 'outcome' | 'exitCode' | 'receipt'> & { stderr?: string }) {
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

/** A prompt hook ended the turn of a message the engine keeps in its conversation: every
 *  time, the chat says why there is no answer. */
export function noticeEndedPrompt(session: PtySession, hook: RegisteredHook, reason: string): void {
  const outcome = 'stopped this message before the model was called; the next message is read together with it'
  queueHookExecutionNotice(session.id, hook, outcome, reason, randomUUID())
  flushHookNotices(session)
}

/** The same for the hooks the client ran on a result itself (`mcp:response` `postHooks`, client input). */
export function noticeClientStoppedCall(session: PtySession, reported: unknown): void {
  const ran = (reported as { ran?: unknown } | undefined)?.ran
  for (const run of Array.isArray(ran) ? (ran as (Partial<PostHookRun> | null)[]) : []) {
    if (typeof run?.hookId !== 'string') continue
    const hook = getHook(session.id, run.hookId)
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
