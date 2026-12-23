// A task that waits for the person: while its permission card is open on a
// connected client the command has not started, so neither its deadline nor the
// foreground wait runs. The wait is kept in the task's record: it survives a
// server restart, and a card lost with its app is asked again, not failed
// (mcp-task-lost.ts).
import type { PtySession } from '../types/pty'
import { errorLog } from '../logging'
import type { McpTaskStore } from './mcp-task-store'
import { personWaitMs, taskDeadline, type TaskRecord } from './mcp-task-record'

/** While a card is open the deadline moves on with the clock: no need to look at it more often. */
export const OPEN_CARD_CHECK_MS = 5_000

/** The calls and cards each socket reported last: a repeated report costs nothing. */
const reported = new WeakMap<object, string>()

/** Starts or ends the open card's wait. False: nothing changed. */
export function setPersonWait(task: TaskRecord, open: boolean, now = Date.now()): void | false {
  if (open === (task.person?.since !== undefined)) return false
  task.person = { asked: open || !!task.person?.asked, ms: personWaitMs(task, now), ...(open ? { since: now } : {}) }
}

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

/**
 * The client's report for the session's tasks: `waiting` have an open card,
 * `known` are all the calls it holds; without `known` no client is connected. A
 * call it does not name keeps `asked`: a relaunched app reports none, and the
 * card it lost was never answered.
 */
export async function holdTasksForPerson(
  store: McpTaskStore,
  session: PtySession,
  waiting: ReadonlySet<string>,
  known?: ReadonlySet<string>,
): Promise<void> {
  const owner = session.mcpEndpoint?.id
  if (!owner) return
  const key = known ? JSON.stringify([[...waiting], [...known]]) : ''
  if (known && reported.get(session.ws) === key) return
  reported.set(session.ws, key)
  try {
    for (const { taskId, owner: of } of await store.working()) {
      if (of !== owner) continue
      const open = waiting.has(taskId)
      await store.update(owner, taskId, (task) => {
        const asked = open || (!!task.person?.asked && !known?.has(taskId))
        const changed = setPersonWait(task, open) !== false
        if (!changed && asked === !!task.person?.asked) return false
        task.person = { ...task.person!, asked }
      })
    }
  } catch (error) {
    reported.delete(session.ws)
    errorLog('Permission wait of a task was not recorded; the next report repeats it', { error: String(error) })
  }
}
