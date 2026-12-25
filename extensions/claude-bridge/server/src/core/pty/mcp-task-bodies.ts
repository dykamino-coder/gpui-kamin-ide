// The whole records of the tasks: a file each, or memory for a foreground
// command that settles within the grace window and never touches the disk.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { errorLog } from '../logging'
import { prepareTask, temporaryName, unlinkIfPresent } from './mcp-task-files'
import type { TaskLedger } from './mcp-task-ledger'
import type { TaskMarkers } from './mcp-task-markers'
import { taskMetadata, taskPending, type TaskRecord } from './mcp-task-record'

export class TaskBodies {
  private memory = new Map<string, TaskRecord>()
  /** Metadata of tasks whose record is being removed. */
  private retiring = new Map<string, TaskRecord>()
  private removals = new Set<string>()
  // Rename succeeded but the directory flush failed. Retain only metadata
  // until this task is accessed again. Never replay or overwrite its outcome.
  private unconfirmed = new Map<string, { task: TaskRecord; size: number }>()
  constructor(
    private directory: string,
    private now: () => number,
    private ledger: TaskLedger,
    private markers: TaskMarkers,
  ) {}
  /** The record while it is only in memory. */
  held(id: string): TaskRecord | undefined {
    return this.memory.get(id)
  }
  /** The task's metadata, once an outcome published earlier is durable. */
  async current(owner: string, id: string) {
    const pending = this.unconfirmed.get(id)
    if (pending && pending.task.owner === owner) {
      await this.markers.syncDirectory()
      this.ledger.index(pending.task, pending.size)
      this.unconfirmed.delete(id)
      await this.markers.repair(pending.task)
    }
    return this.ledger.records.get(id)
  }
  async read(task: TaskRecord): Promise<TaskRecord> {
    const held = this.memory.get(task.taskId)
    if (held) return structuredClone(held)
    if (!task.result) return structuredClone(task)
    return JSON.parse(await fs.readFile(path.join(this.directory, `${task.taskId}.json`), 'utf8')) as TaskRecord
  }
  /** Keeps a record that is not on disk in memory; any other goes to disk. */
  async store(task: TaskRecord): Promise<void> {
    if (this.memory.has(task.taskId)) this.hold(task)
    else await this.save(task)
  }
  hold(task: TaskRecord): void {
    const size = this.ledger.admit(task, JSON.stringify(task))
    this.memory.set(task.taskId, task)
    this.ledger.index(task, size)
  }
  /** Writes `task` to disk in place of the record in memory, which stays if the write fails. */
  async moveToDisk(held: TaskRecord, task: TaskRecord): Promise<void> {
    this.memory.delete(task.taskId)
    try {
      await this.save(task)
    } catch (error) {
      this.memory.set(task.taskId, held)
      throw error
    }
  }
  /** Keeps only the metadata of a settled record in memory. */
  dropResult(held: TaskRecord): void {
    this.memory.set(held.taskId, taskMetadata(held))
  }
  async save(task: TaskRecord): Promise<void> {
    const text = JSON.stringify(task)
    const size = this.ledger.admit(task, text)
    const file = path.join(this.directory, `${task.taskId}.json`)
    const temporary = temporaryName(file)
    const newReservation = !this.markers.has(task.taskId)
    let published = false
    try {
      await prepareTask(temporary, text, this.markers.reserve(task))
      await fs.rename(temporary, file)
      published = true
      // POSIX rename durability needs the directory entry flushed as well.
      await this.markers.syncDirectory()
    } catch (error) {
      if (published) {
        // A rejected first admission must not reappear on restart. Never remove an existing record.
        const previous = this.ledger.records.get(task.taskId)
        if (!previous) await this.remove(task.taskId).catch(() => this.removals.add(task.taskId))
        else if (taskPending(previous) && !taskPending(task))
          this.unconfirmed.set(task.taskId, { task: taskMetadata(task), size })
      } else {
        try {
          await unlinkIfPresent(temporary)
        } finally {
          if (newReservation) await this.markers.remove(task.taskId)
        }
      }
      throw error
    }
    // The result is readable even if auxiliary metadata fails. The caller does
    // not acknowledge settlement until the durable capacity release succeeds.
    this.ledger.index(task, size)
    if (task.status !== 'working') await this.markers.repair(task)
  }
  /** Applies `change` to a pending task. A settled one is returned as it is. */
  async change(owner: string, id: string, change: (task: TaskRecord) => void | false): Promise<TaskRecord | undefined> {
    const previous = await this.current(owner, id)
    if (!previous || previous.owner !== owner) return undefined
    if (!taskPending(previous)) return this.read(previous)
    const task = structuredClone(this.memory.get(id) ?? previous)
    if (change(task) === false) return undefined
    // Every terminal path releases input, including execution deadlines.
    if (task.status !== 'working' && typeof previous.input.command === 'string') task.command = previous.input.command
    task.lastUpdatedAt = new Date(this.now()).toISOString()
    await this.store(task)
    return structuredClone(task)
  }
  /** The task is over for everybody: its record is removed by `removeRetired`. */
  retire(task: TaskRecord): void {
    this.memory.delete(task.taskId)
    this.retiring.set(task.taskId, taskMetadata(task))
    this.forget(task.taskId)
    this.removals.add(task.taskId)
  }
  /** Removals that failed are tried again with every request. */
  async removeRetired(): Promise<void> {
    for (const id of this.removals) {
      try {
        await this.remove(id)
        this.removals.delete(id)
      } catch (error) {
        errorLog('Task expiry failed; will retry', { taskId: id, error: String(error) })
      }
    }
  }
  async remove(id: string): Promise<void> {
    const task = this.ledger.records.get(id) ?? this.retiring.get(id)
    // Eviction releases payload capacity, not the executor's right to obtain
    // its lost ACK. Keep a small durable proof until the executor confirms it.
    if (task?.delivery && !taskPending(task) && !task.delivery.outcomeAcknowledged) {
      await this.markers.addReceipt(task.owner, id, task.delivery.executorId)
    }
    if (!this.memory.delete(id)) await unlinkIfPresent(path.join(this.directory, `${id}.json`))
    this.forget(id)
    this.retiring.delete(id)
    try {
      await this.markers.remove(id)
      // Failed admission has no index entry. Persist its rollback before returning.
      if (!task) await this.markers.syncDirectory()
    } catch (error) {
      this.removals.add(id)
      errorLog('Removed task reservation cleanup failed; will retry', { taskId: id, error: String(error) })
      throw error
    }
  }
  private forget(id: string): void {
    this.unconfirmed.delete(id)
    this.ledger.forget(id)
  }
}
