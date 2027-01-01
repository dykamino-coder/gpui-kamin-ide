// Claude's CLI goes on when a hook fails or gets no answer, and says so only in
// its transcript. A check the person relies on would then be missing in
// silence, so the chat names the hook and why it gave no decision.
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { PtySession } from '../types/pty'
import { flushHookNotices, queueHookExecutionNotice } from './hook-notices'
import { getHook } from './registry'
import { brokenHow, hookName } from './stopped-call-notice'
import type { HookEvent } from './types'

interface FailedHook {
  type?: unknown
  hookEvent?: unknown
  /** The URL the CLI called, for a hook that ran out of time. */
  command?: unknown
  stderr?: unknown
  exitCode?: unknown
  timedOut?: unknown
}

const WITHOUT: Partial<Record<HookEvent, string>> = {
  PreToolUse: 'the tool call went on without this check',
  PostToolUse: 'the tool result went on without this check',
}

/** Why the CLI got no answer, without the address it called. */
function unanswered({ stderr, exitCode, timedOut }: FailedHook): string {
  if (timedOut) return 'timed out'
  const cause = typeof stderr === 'string' ? /^(HTTP \d{3}|[a-z][a-z ]{0,60}$)/i.exec(stderr.trim())?.[0] : undefined
  if (cause) return `got no answer from Bridge (${cause})`
  return exitCode ? `failed with exit code ${Number(exitCode)}` : 'gave no answer'
}

/** Records the CLI has just written: once per hook and kind of failure in a session. */
export function noticeFailedHooks(session: PtySession, entries: readonly JsonlEntry[]): void {
  let noticed = false
  for (const entry of entries) {
    const failed = entry.type === 'attachment' ? (entry.attachment as FailedHook | undefined) : undefined
    if (failed?.type !== 'hook_non_blocking_error' && !(failed?.type === 'hook_cancelled' && failed.timedOut)) continue
    if (typeof failed.hookEvent !== 'string') continue
    const id = /\/api\/hooks\/[^/]+\/[^/]+\/([0-9a-f-]{32,36})/.exec(`${failed.command} ${failed.stderr}`)?.[1]
    const hook = id ? getHook(session.id, id) : undefined
    if (hook?.source.kind === 'bridge') continue // Bridge's own observers check nothing for the person
    const event = failed.hookEvent as HookEvent
    const how = (hook?.failure && brokenHow(hook.failure)) ?? unanswered(failed)
    queueHookExecutionNotice(
      session.id,
      hook ?? { event, source: { kind: 'bridge' } },
      hook ? `${hookName(hook.handler)} ${how}` : how,
      WITHOUT[event] ?? 'the chat went on without it',
      '',
      typeof entry.uuid === 'string' ? entry.uuid : undefined,
    )
    noticed = true
  }
  if (noticed) flushHookNotices(session)
}
