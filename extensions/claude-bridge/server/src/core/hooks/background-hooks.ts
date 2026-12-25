// Background hooks (`async`, `asyncRewake`) of the events Bridge runs itself.
//
// Claude Code starts such a command and goes on (its hooks reference and CLI
// 2.1.177): the answer decides nothing. What an `async` hook adds reaches the
// model with the next message; an `asyncRewake` hook that exits with 2 starts a
// turn with its text. Whatever Bridge runs a hook for calls it through
// `callHook`, so this holds for every engine whose hooks Bridge relays. A hook the
// CLI starts itself goes to the dispatcher (cli-webhook.ts): the CLI waits for it.
import { noteForModel, pendingModelNotes, tellModel } from '../pty/model-notes'
import { getSession } from '../pty/session-registry'
import type { PtySession } from '../types/pty'
import { warnLog } from '../logging'
import { isRecord } from '../utils/is-record'
import { dispatchHook } from './dispatcher'
import { runsInBackground } from './hook-capabilities'
import { openClientWs } from './reattach-wait'
import { getHook } from './registry'
import type { HookExecutionResult, HookInputPayload, RegisteredHook } from './types'

/** Claude Code cuts what a hook adds to the context at this length. */
const CONTEXT_LIMIT = 10_000
/** What hooks may add before one message: a hook on every tool call of a long turn adds as often. */
const PENDING_LIMIT = 64_000

/** Run a hook where it belongs; a background one is only started here. */
export async function callHook(...call: Parameters<typeof dispatchHook>): Promise<HookExecutionResult> {
  const [sessionId, hookId, payload, wsSource, tokenId, context] = call
  const hook = getHook(sessionId, hookId)
  if (!hook || hook.blockedReason || !runsInBackground(hook.handler)) return dispatchHook(...call)
  // A chat that ends has no turn to hold up. With its client away the hook has
  // not started yet, and what waits for a hook at the end waits for that.
  if (hook.event === 'SessionEnd' && !openClientWs(wsSource)) return dispatchHook(...call)
  // The caller's budget is how long it would wait; the hook has its own time.
  dispatchHook(sessionId, hookId, payload, wsSource, tokenId, context, { detached: true })
    .then((result) => deliver(hook, payload, result))
    .catch((error) => warnLog('Background hook result was not delivered', { sessionId, hookId, error: String(error) }))
  return { stdout: '', stderr: '', exitCode: 0, outcome: 'success', durationMs: 0 }
}

/** The chats whose running or next turn a hook asked for. */
const woken = new WeakSet<PtySession>()

/** Whether the turn that ends was asked for by a hook: its Stop hooks are told
 *  so (`stop_hook_active`), or one that always asks would never let the chat rest. */
export function takeWake(session: PtySession): boolean {
  return woken.delete(session)
}

async function deliver(hook: RegisteredHook, payload: HookInputPayload, result: HookExecutionResult): Promise<void> {
  const session = getSession(hook.sessionId)
  if (!session || session.teardown || hook.handler.type !== 'command') return
  const name = payload.tool_name ? `${hook.event}:${String(payload.tool_name)}` : hook.event
  if (hook.handler.asyncRewake) {
    if (result.exitCode !== 2) return
    woken.add(session)
    // Loaded here: the way to the chat's input imports the hooks.
    const { submitText } = await import('../pty/session-calls')
    submitText(session.id, wakeText(name, result.stderr.trim() || result.stdout.trim()))
    return
  }
  for (const line of addedContext(name, result)) {
    const pending = pendingModelNotes(session.id)
    if (pending.includes(line)) continue
    // The start of a chat runs again on a resume: the same words are not repeated.
    if (hook.event === 'SessionStart') noteForModel(session.id, line)
    else if (pending.reduce((sum, { length }) => sum + length, line.length) <= PENDING_LIMIT)
      tellModel(session.id, line)
    else noteForModel(session.id, 'Bridge note: more output of background hooks before this message was left out.')
  }
}

/** The CLI's own message for it, so the chat draws it the same on every engine. */
export function wakeText(name: string, text: string): string {
  return [
    '<task-notification>',
    '<summary>Stop hook feedback</summary>',
    '</task-notification>',
    '<system-reminder>',
    `Stop hook blocking error from command "${name}": ${text}`,
    '</system-reminder>',
  ].join('\n')
}

/** What a hook's JSON adds for the model: the whole output, or a line of it. */
function addedContext(name: string, result: HookExecutionResult): string[] {
  const answer = result.jsonOutput ?? jsonLine(result.stdout)
  if (result.exitCode !== 0 || !answer) return []
  const specific = isRecord(answer.hookSpecificOutput) ? answer.hookSpecificOutput : {}
  const context = specific.additionalContext ?? answer.additionalContext
  return [text(answer.systemMessage), text(context) && `${name} hook additional context: ${text(context)}`].filter(
    (line): line is string => !!line,
  )
}

const text = (value: unknown) => (typeof value === 'string' ? value.trim().slice(0, CONTEXT_LIMIT) : '')

function jsonLine(stdout: string): Record<string, unknown> | undefined {
  for (const line of stdout.split('\n')) {
    if (!line.trim().startsWith('{')) continue
    try {
      const value: unknown = JSON.parse(line)
      if (isRecord(value)) return value
    } catch {
      /* output that only looks like JSON */
    }
  }
}
