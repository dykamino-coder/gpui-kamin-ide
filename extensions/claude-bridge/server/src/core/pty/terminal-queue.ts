// Texts that go to the CLI by its terminal, one at a time: the next waits
// until the CLI has finished the command before it.
import type { PtySession } from '../types/pty'
import { onInputActivity } from './input-activity'
import { closePrompt } from './prompt-wait'
import { hasPendingTerminalCommand } from './terminal-command-receipts'
// Commands share one completion observer, including sessions without a mod.
const terminalQueues = new WeakMap<
  PtySession,
  { tasks: Array<{ run: () => void; cancel: () => void }>; active: boolean; closed: boolean; wake?: () => void }
>()
/** Stop the outer queue before coordinator callbacks can wake its next item. */
export function closeTerminalQueue(session: PtySession): void {
  closePrompt(session)
  const queue = terminalQueues.get(session)
  if (!queue || queue.closed) return
  queue.closed = true
  queue.wake?.()
  cancelTerminalTasks(session)
}
/** Every text that has not begun goes back. */
export function cancelTerminalTasks(session: PtySession): void {
  for (const task of terminalQueues.get(session)?.tasks.splice(0) ?? []) task.cancel()
}
export function enqueueTerminal(session: PtySession, task: (done: () => void) => void, cancel: () => void): void {
  let queue = terminalQueues.get(session)
  if (!queue) terminalQueues.set(session, (queue = { tasks: [], active: false, closed: false }))
  if (queue.closed) return cancel()
  const pump = () => {
    queue.wake?.()
    queue.wake = undefined
    if (queue.closed || queue.active || !queue.tasks.length) return
    if (session.state === 'running' && hasPendingTerminalCommand(session)) {
      queue.wake = onInputActivity(session, pump)
      return
    }
    queue.active = true
    queue.tasks.shift()!.run()
  }
  queue.tasks.push({
    cancel,
    run: () =>
      task(() => {
        queue.active = false
        pump()
      }),
  })
  pump()
}
