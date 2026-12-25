// What is known of every task without opening its record: metadata, size, order
// and the capacity it takes. Who waits for a task to settle is woken here.
import { randomUUID } from 'node:crypto'
import { TaskAdmissionError } from './mcp-task-admission'
import { McpTaskIssuedIndex } from './mcp-task-issued-index'
import { recordLimit, taskMetadata, taskPending, TASK_LIMITS, type TaskRecord } from './mcp-task-record'

const NONE: ReadonlySet<string> = new Set()

export class TaskLedger {
  readonly records = new Map<string, TaskRecord>()
  /** Outcomes a client has received, oldest first. */
  readonly issued = new McpTaskIssuedIndex()
  /** When the next settled task expires. */
  nextExpiry = Infinity
  /** Bytes taken, with the room reserved for the results of working tasks. */
  bytes = 0
  private sizes = new Map<string, number>()
  private owners = new Map<string, Set<string>>()
  private activeOwners = new Map<string, number>()
  private activeCount = 0
  private inlineOwners = new Map<string, string>()
  private inlineCounts = new Map<string, number>()
  /** Waiters for a record leaving `working`, woken right after the record is saved. */
  private settledWaiters = new Map<string, Set<() => void>>()

  /** The owner's tasks, oldest first. */
  owned(owner: string): ReadonlySet<string> {
    return this.owners.get(owner) ?? NONE
  }
  isActive(owner: string): boolean {
    return (this.activeOwners.get(owner) ?? 0) > 0
  }
  cost(task: TaskRecord, size: number): number {
    // Input is released on settlement, but the full original command is retained.
    return taskPending(task) ? Math.max(size, recordLimit()) : size + (task.resultIssuedAt ? 0 : 128)
  }
  /** Byte size of `task`, checked against the retained-bytes limit. */
  admit(task: TaskRecord, text: string): number {
    const size = Buffer.byteLength(text)
    const previous = this.records.get(task.taskId)
    const previousCost = previous ? this.cost(previous, this.sizes.get(task.taskId)!) : 0
    if (this.bytes - previousCost + this.cost(task, size) > TASK_LIMITS.bytes)
      throw new TaskAdmissionError('retained_bytes')
    return size
  }
  /** `unread`: capacity held by records that could not be read yet. */
  checkActive(owner: string, unread: { all: number; own: number }): void {
    if (this.activeCount + this.inlineOwners.size + unread.all >= TASK_LIMITS.active)
      throw new TaskAdmissionError('active_global')
    if (
      (this.activeOwners.get(owner) ?? 0) + (this.inlineCounts.get(owner) ?? 0) + unread.own >=
      TASK_LIMITS.activePerOwner
    )
      throw new TaskAdmissionError('active_owner')
  }
  /** Capacity for a call that keeps no record; the returned release gives it back once. */
  holdInline(owner: string): () => void {
    const id = randomUUID()
    this.inlineOwners.set(id, owner)
    this.inlineCounts.set(owner, (this.inlineCounts.get(owner) ?? 0) + 1)
    return () => {
      if (this.inlineOwners.delete(id)) {
        const count = this.inlineCounts.get(owner)! - 1
        if (count) this.inlineCounts.set(owner, count)
        else this.inlineCounts.delete(owner)
      }
    }
  }
  index(task: TaskRecord, size: number, indexIssued = true): void {
    const issued = !taskPending(task) && task.resultIssuedAt
    this.unindex(task.taskId, this.records.get(task.taskId)?.owner === task.owner, !!issued)
    this.records.set(task.taskId, taskMetadata(task))
    this.sizes.set(task.taskId, size)
    let owner = this.owners.get(task.owner)
    if (!owner) this.owners.set(task.owner, (owner = new Set()))
    owner.add(task.taskId)
    this.bytes += this.cost(task, size)
    if (issued && indexIssued) this.issued.set(task.taskId, issued)
    if (task.status === 'working') {
      this.activeCount++
      this.activeOwners.set(task.owner, (this.activeOwners.get(task.owner) ?? 0) + 1)
    } else this.nextExpiry = Math.min(this.nextExpiry, Date.parse(task.lastUpdatedAt) + task.ttlMs)
    if (task.status !== 'working') this.wake(task.taskId)
  }
  /** The task is gone: its capacity is free and its waiters look again. */
  forget(id: string): void {
    this.unindex(id, false, false)
    this.wake(id)
  }
  private unindex(id: string, preserveOwner: boolean, preserveIssued: boolean): void {
    const task = this.records.get(id)
    if (!task) return
    this.bytes -= this.cost(task, this.sizes.get(id)!)
    if (task.status === 'working') {
      this.activeCount--
      const count = this.activeOwners.get(task.owner)! - 1
      if (count) this.activeOwners.set(task.owner, count)
      else this.activeOwners.delete(task.owner)
    }
    if (!preserveOwner) {
      const owner = this.owners.get(task.owner)!
      owner.delete(id)
      if (!owner.size) this.owners.delete(task.owner)
    }
    this.records.delete(id)
    this.sizes.delete(id)
    if (!preserveIssued) this.issued.delete(id)
  }
  /** Directory enumeration is unrelated to admission order. The owner order is
   *  rebuilt only when recovering records, never on the ordinary admission path. */
  sortByCreation(owners: Iterable<string>): void {
    for (const owner of owners) {
      const ids = [...this.owners.get(owner)!]
      ids.sort((a, b) => this.records.get(a)!.createdAt.localeCompare(this.records.get(b)!.createdAt))
      this.owners.set(owner, new Set(ids))
    }
  }
  private wake(id: string): void {
    const waiters = this.settledWaiters.get(id)
    if (!waiters) return
    this.settledWaiters.delete(id)
    for (const wake of waiters) wake()
  }
  /** Calls `wake` once when the task is saved in a terminal state; returns the
   *  unsubscribe. Callers re-read the record afterwards, so a spurious wake is safe. */
  onSettled(id: string, wake: () => void): () => void {
    let waiters = this.settledWaiters.get(id)
    if (!waiters) this.settledWaiters.set(id, (waiters = new Set()))
    waiters.add(wake)
    return () => {
      waiters!.delete(wake)
      if (waiters!.size === 0 && this.settledWaiters.get(id) === waiters) this.settledWaiters.delete(id)
    }
  }
}
