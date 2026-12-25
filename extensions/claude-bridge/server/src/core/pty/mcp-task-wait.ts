import type { McpTaskStore, TaskRecord } from './mcp-task-store'
import type { PtySession } from '../types/pty'
import { personWaitMs, taskDeadline } from './mcp-task-record'
import { setPersonWait } from './mcp-task-person'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.mcp-task-wait')

/** While a card is open the deadline moves on with the clock: no need to look at it more often. */
const OPEN_CARD_CHECK_MS = 5_000

/** Nobody can answer a card without its client: a restarted server knows of it only from the record. */
export async function endLostWait(
  store: McpTaskStore,
  task: TaskRecord,
  session: PtySession | undefined,
): Promise<TaskRecord> {
  if (task.person?.since === undefined || session?.ws.readyState === 1) return task
  return (await store.update(task.owner, task.taskId, (record) => setPersonWait(record, false))) ?? task
}

/** When the task's deadline is to be looked at next. */
export function deadlineCheckAt(task: TaskRecord): number {
  return task.person?.since === undefined
    ? taskDeadline(task)
    : Math.max(taskDeadline(task), Date.now() + OPEN_CARD_CHECK_MS)
}

/** Subscribe before reading: settlement between the read and wait must wake it.
 *  The grace is for the command: time its permission card is open is not in it. */
export async function waitForTask(
  store: McpTaskStore,
  owner: string,
  taskId: string,
  graceMs: number,
  signal?: AbortSignal,
): Promise<TaskRecord | undefined> {
  const started = Date.now()
  for (;;) {
    let wake!: () => void
    const woken = new Promise<void>((resolve) => (wake = resolve))
    const unsubscribe = store.onSettled(taskId, wake)
    try {
      const task = await store.get(owner, taskId)
      const deadline = started + graceMs + (task ? personWaitMs(task) : 0)
      if (!task || task.status !== 'working' || Date.now() >= deadline || signal?.aborted) return task
      const least = task.person?.since === undefined ? 0 : Math.min(graceMs, OPEN_CARD_CHECK_MS)
      let timer: ReturnType<typeof setTimeout> | undefined
      signal?.addEventListener('abort', wake, { once: true })
      try {
        await Promise.race([
          woken,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, Math.max(least, deadline - Date.now()))
          }),
        ])
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener('abort', wake)
      }
    } finally {
      unsubscribe()
    }
  }
}
