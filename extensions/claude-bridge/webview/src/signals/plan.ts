import { taskWindow } from './task-window'
import { taskCreation } from './jsonl-project'
import { stripMcpPrefix } from '../lib/mcp-tool-name'

// CLI stores only these three; `deleted` is a TaskUpdate action (tombstone),
// not a persisted status. Keep `cancelled`/`failed` for forward-compat in case
// a future CLI version extends the enum.
export type TaskStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled' | 'failed'

export interface PlanTask {
  id: string
  subject: string
  description?: string
  activeForm?: string
  status: TaskStatus
  metadata?: Record<string, unknown>
  createdAt: string | undefined
  updatedAt: string | undefined
}

export interface PlanSnapshot {
  tasks: PlanTask[]
  total: number
  completed: number
  inProgress: number
  allDone: boolean
}

/** Walk the active tab's JSONL stream and rebuild the plan from
 *  `TaskCreate` / `TaskUpdate` calls.
 *
 *  IDs: CLI assigns task IDs via a persistent high-water-mark file, so a
 *  fresh session in an existing project can start at #20 or #25 — NOT #1.
 *  We can't simulate that counter, so we parse the real ID out of each
 *  TaskCreate's tool_result string (`Task #<id> created successfully: …`)
 *  by looking up the matching tool_use.id. Any TaskCreate whose
 *  tool_result hasn't streamed in yet falls back to a sequential `live-N`
 *  placeholder; once the result arrives the computed re-runs and picks up
 *  the real id.
 *
 *  TaskUpdate can change subject/description/activeForm in addition to
 *  status; `status: 'deleted'` is a tombstone that removes the task
 *  entirely (see TaskUpdateTool.ts — deleteTask() returns early). */
export const activePlan = taskWindow<PlanSnapshot>('plan', ({ calls, result, previous, from }) => {
  let tasks: PlanTask[] = previous ? previous.tasks.slice() : []
  let deleted: Set<number> | undefined
  const byId = new Map<string, number>()
  for (let i = 0; i < tasks.length; i++) byId.set(tasks[i]!.id, i)
  let livePlaceholder = 0

  for (let i = from; i < calls.length; i++) {
    const { block: b, timestamp: ts } = calls[i]!
    const reply = result(b.id)
    if (reply?.is_error) continue
    if (stripMcpPrefix(String(b.name)) === 'TaskCreate') {
      const resolved = taskCreation(reply?.content)?.[1]
      const idStr = resolved ?? `live-${++livePlaceholder}`
      const md = b.input?.metadata
      const t: PlanTask = {
        id: idStr,
        subject: String(b.input?.subject ?? b.input?.description ?? '(untitled)'),
        description: typeof b.input?.description === 'string' ? b.input.description : undefined,
        activeForm: typeof b.input?.activeForm === 'string' ? b.input.activeForm : undefined,
        status: 'pending',
        metadata: md && typeof md === 'object' && !Array.isArray(md) ? { ...md as Record<string, unknown> } : undefined,
        createdAt: ts,
        updatedAt: ts,
      }
      tasks.push(t)
      byId.set(idStr, tasks.length - 1)
    } else {
      const tid = b.input?.taskId != null ? String(b.input.taskId) : null
      if (!tid) continue
      const index = byId.get(tid)
      if (index === undefined) continue
      const st = b.input?.status
      if (st === 'deleted') {
        deleted ??= new Set()
        deleted.add(index)
        byId.delete(tid)
        continue
      }
      // Never mutate an item already published to a renderer.
      const existing = previous ? { ...tasks[index]! } : tasks[index]!
      tasks[index] = existing
      if (typeof st === 'string') existing.status = st as TaskStatus
      if (typeof b.input?.subject === 'string') existing.subject = b.input.subject
      if (typeof b.input?.description === 'string') existing.description = b.input.description
      if (typeof b.input?.activeForm === 'string') existing.activeForm = b.input.activeForm
      // Merge metadata per CLI semantics: null-valued keys are deletes,
      // everything else overwrites. Missing input.metadata leaves it alone.
      const mdPatch = b.input?.metadata
      if (mdPatch && typeof mdPatch === 'object' && !Array.isArray(mdPatch)) {
        const merged: Record<string, unknown> = { ...(existing.metadata ?? {}) }
        for (const [k, v] of Object.entries(mdPatch as Record<string, unknown>)) {
          if (v === null) delete merged[k]
          else merged[k] = v
        }
        existing.metadata = Object.keys(merged).length > 0 ? merged : undefined
      }
      existing.updatedAt = ts ?? existing.updatedAt
    }
  }

  if (deleted) tasks = tasks.filter((_, i) => !deleted.has(i))
  if (tasks.length === 0) return null
  let completed = 0, inProgress = 0
  for (const task of tasks) {
    if (task.status === 'completed') completed++
    else if (task.status === 'in_progress') inProgress++
  }
  return {
    tasks,
    total: tasks.length,
    completed,
    inProgress,
    allDone: completed === tasks.length,
  }
})
