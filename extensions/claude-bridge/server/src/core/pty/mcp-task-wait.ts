import type { McpTaskStore, TaskRecord } from './mcp-task-store'
import { personWaitMs } from './mcp-task-record'
import { OPEN_CARD_CHECK_MS } from './mcp-task-person'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.mcp-task-wait')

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
