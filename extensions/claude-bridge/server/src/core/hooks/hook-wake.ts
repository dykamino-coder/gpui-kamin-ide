// The turn a background hook asks for (`asyncRewake`): its text, and what the
// Stop hooks of that turn are told.
import { parseHookWake } from '@kamin/bridge-contracts/task-notification'
import type { PtySession } from '../types/pty'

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

/** The chats whose last text came from such a hook. */
const woken = new WeakSet<PtySession>()

/** The engine took a text. One that was refused asks for no turn, and a person's
 *  own message begins a turn of its own, whatever became of the one before. */
export function noteTextTaken(session: PtySession, text: string): void {
  if (parseHookWake(text)) woken.add(session)
  else woken.delete(session)
}

/** Whether the turn that ends was asked for by a hook: its Stop hooks are told
 *  so (`stop_hook_active`), or one that always asks would never let the chat rest. */
export function takeWake(session: PtySession): boolean {
  return woken.delete(session)
}
