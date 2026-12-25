// Reads back the records a stopped server left. A record that cannot be read
// is tried again with every request and never stands in the way of the others.
import { promises as fs } from 'node:fs'
import { errorLog } from '../logging'
import type { TaskBodies } from './mcp-task-bodies'
import { openTaskDirectory, taskFiles } from './mcp-task-files'
import type { TaskLedger } from './mcp-task-ledger'
import type { TaskMaintenance } from './mcp-task-maintenance'
import type { TaskMarkers } from './mcp-task-markers'
import { recordLimit, taskPending, TASK_LIMITS, type TaskRecord } from './mcp-task-record'

/** The record in `text`. Throws on one that no version of the store wrote. */
function parseRecord(name: string, text: string): TaskRecord {
  const task = JSON.parse(text) as TaskRecord
  if (
    !task ||
    task.taskId + '.json' !== name ||
    typeof task.owner !== 'string' ||
    typeof task.toolName !== 'string' ||
    !task.input ||
    typeof task.input !== 'object' ||
    Array.isArray(task.input) ||
    !Number.isFinite(Date.parse(task.createdAt)) ||
    !Number.isFinite(task.ttlMs) ||
    task.ttlMs <= 0 ||
    task.ttlMs > TASK_LIMITS.ttlMs ||
    (task.executionDeadlineMs !== undefined &&
      (!Number.isFinite(task.executionDeadlineMs) ||
        task.executionDeadlineMs > Date.parse(task.createdAt) + task.ttlMs ||
        task.executionDeadlineMs < Date.parse(task.createdAt))) ||
    !['working', 'indeterminate', 'completed', 'failed', 'cancelled'].includes(task.status)
  )
    throw new Error('Invalid task record')
  if (task.legacySending) {
    // Stopped between recording a legacy delivery and its send: whether
    // the host received the command is unknowable and it cannot be
    // replayed, so the outcome is unresolved now, not at the deadline.
    delete task.legacySending
    if (task.status === 'working') task.status = 'indeterminate'
  }
  return task
}

export class TaskRecovery {
  private opened = false
  /** Names of record files not read yet. */
  private unread = new Set<string>()
  constructor(
    private directory: string,
    private now: () => number,
    private ledger: TaskLedger,
    private markers: TaskMarkers,
    private bodies: TaskBodies,
    private maintenance: TaskMaintenance,
  ) {}
  /** Owner reservations survive payload read failures. Legacy unknown owners
   *  reserve global capacity; their later recovery must pass admission again. */
  heldBy(owner: string): { all: number; own: number } {
    return this.markers.heldBy(this.unread, owner)
  }
  async load(): Promise<void> {
    if (!this.opened) await this.open()
    if (!this.unread.size) return
    const owners = new Set<string>()
    const issued: [string, string][] = []
    const limit = recordLimit()
    for await (const row of taskFiles(this.directory, this.unread, limit)) {
      const { name, file } = row
      if ('error' in row) {
        const { error } = row
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          this.unread.delete(name)
          continue
        }
        // Unreadable is not corrupt. Retain the original name and retry on the
        // next operation, without preventing healthy neighbours from running.
        errorLog('Task record read failed; will retry', { file, error: String(error) })
        continue
      }
      let task: TaskRecord
      try {
        if (row.size > limit) throw new Error('Task storage byte capacity exceeded')
        task = parseRecord(name, row.text)
      } catch (error) {
        errorLog('Task record unavailable; isolating from delivery', { file, error: String(error) })
        await this.quarantine(name, file)
        continue
      }
      if (task.status !== 'working' && this.now() >= Date.parse(task.lastUpdatedAt) + task.ttlMs) {
        this.bodies.retire(task)
        this.unread.delete(name)
        continue
      }
      try {
        this.admit(task, row.size)
      } catch (error) {
        errorLog('Task recovery admission deferred; will retry', { file, error: String(error) })
        continue
      }
      this.unread.delete(name)
      owners.add(task.owner)
      if (!taskPending(task) && task.resultIssuedAt) issued.push([task.taskId, task.resultIssuedAt])
    }
    this.ledger.issued.restore(issued)
    this.ledger.sortByCreation(owners)
  }
  private async open(): Promise<void> {
    const names = await openTaskDirectory(this.directory)
    for (const name of names) if (/^[a-f0-9-]{36}\.json$/.test(name)) this.unread.add(name)
    this.markers.adopt(names)
    this.opened = true
    this.markers.dropOrphans(this.unread)
  }
  /** Re-admits live work, but never makes a readable result depend on an
   *  auxiliary metadata write (including upgrades from legacy JSON). */
  private admit(task: TaskRecord, size: number): void {
    const { taskId } = task
    if (task.status === 'working') this.ledger.checkActive(task.owner, { all: 0, own: 0 })
    this.ledger.index(task, size, false)
    if (!this.markers.isBehind(task)) return
    this.maintenance.schedule(taskId, async () => {
      const current = this.ledger.records.get(taskId)
      if (current) await this.markers.repair(current)
    })
  }
  private async quarantine(name: string, file: string): Promise<void> {
    try {
      await fs.rename(file, file + '.invalid')
      this.unread.delete(name)
      await this.markers.remove(name.slice(0, -5))
    } catch (error) {
      errorLog('Task record quarantine failed; retained for retry after restart', { file, error: String(error) })
    }
  }
}
