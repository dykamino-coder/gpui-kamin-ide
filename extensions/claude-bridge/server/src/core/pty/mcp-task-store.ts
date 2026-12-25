// The durable store of command tasks. Admission and settlement are persisted
// before HTTP replies and WebSocket acknowledgements. Every operation runs
// alone, in the order it was asked for.
import { TaskAdmissionError, TaskPersistenceQueueError } from './mcp-task-admission'
import { TaskBodies } from './mcp-task-bodies'
import { TaskDelivery } from './mcp-task-delivery'
import { TaskLedger } from './mcp-task-ledger'
import { TaskMaintenance } from './mcp-task-maintenance'
import { TaskMarkers } from './mcp-task-markers'
import { commandRow, newTask, taskDeadline, taskPending, TASK_LIMITS, type TaskRecord } from './mcp-task-record'
import { TaskRecovery } from './mcp-task-recovery'
import { TaskRetention } from './mcp-task-retention'

export { taskDeadline, taskPending, taskView, TASK_LIMITS, type TaskRecord } from './mcp-task-record'
export class McpTaskStore {
  private tail: Promise<unknown> = Promise.resolve()
  private queued = 0
  private ledger = new TaskLedger()
  private markers: TaskMarkers
  private bodies: TaskBodies
  private retention: TaskRetention
  private recovery: TaskRecovery
  private delivery: TaskDelivery
  constructor(
    directory: string,
    private now = Date.now,
  ) {
    const maintenance = new TaskMaintenance()
    const markers = (this.markers = new TaskMarkers(directory, maintenance))
    this.bodies = new TaskBodies(directory, now, this.ledger, markers)
    this.retention = new TaskRetention(now, this.ledger, this.bodies)
    this.recovery = new TaskRecovery(directory, now, this.ledger, markers, this.bodies, maintenance)
    this.delivery = new TaskDelivery(now, this.bodies, markers)
  }
  private run<T>(work: () => Promise<T>): Promise<T> {
    if (this.queued >= TASK_LIMITS.queued) return Promise.reject(new TaskPersistenceQueueError())
    this.queued++
    const result = this.tail.then(async () => {
      await this.recovery.load()
      await this.retention.expire()
      return work()
    })
    // Never keep the last caller's payload alive through the queue.
    const release = () => {
      this.queued--
    }
    this.tail = result.then(release, release)
    return result
  }
  /** Admits a task. A non-durable one lives in memory until `persist`; a
   *  server restart forgets it, as it forgets an ordinary inline call. */
  create(
    owner: string,
    toolName: string,
    input: Record<string, unknown>,
    options: { durable?: boolean } = {},
  ): Promise<TaskRecord> {
    return this.run(async () => {
      const inputBytes = Buffer.byteLength(JSON.stringify(input))
      if (inputBytes > TASK_LIMITS.inputBytes) throw new TaskAdmissionError('input_bytes')
      this.ledger.checkActive(owner, this.recovery.heldBy(owner))
      const task = newTask(owner, toolName, input, this.now())
      await this.retention.makeRoom(task)
      if (options.durable === false) this.bodies.hold(task)
      else await this.bodies.save(task)
      return structuredClone(task)
    })
  }
  // Ordinary SSE calls cannot bypass working limits when durable retention is full.
  // Their leases are process-local, just like the existing ordinary request path.
  acquireInline(owner: string): Promise<() => void> {
    return this.run(async () => {
      this.ledger.checkActive(owner, this.recovery.heldBy(owner))
      return this.ledger.holdInline(owner)
    })
  }
  /** Writes an in-memory task to disk after applying `change`, so it survives a
   *  server restart from then on. A task already on disk is just updated. */
  persist(owner: string, id: string, change: (task: TaskRecord) => void): Promise<TaskRecord | undefined> {
    return this.run(async () => {
      const held = this.bodies.held(id)
      if (!held || held.owner !== owner) return this.bodies.change(owner, id, change)
      const task = structuredClone(held)
      if (task.status === 'working') {
        change(task)
        task.lastUpdatedAt = new Date(this.now()).toISOString()
      }
      await this.bodies.moveToDisk(held, task)
      return structuredClone(task)
    })
  }
  /** Drops the result body of a settled in-memory task once it was returned
   *  inline; its metadata stays listed until the record expires. */
  release(owner: string, id: string): Promise<void> {
    return this.run(async () => {
      const held = this.bodies.held(id)
      if (held?.owner === owner && held.status !== 'working') this.bodies.dropResult(held)
    })
  }
  /** Whether the task's record is on disk (false for an in-memory or unknown task). */
  isDurable(id: string): boolean {
    return this.ledger.records.has(id) && !this.bodies.held(id)
  }
  onSettled(id: string, wake: () => void): () => void {
    return this.ledger.onSettled(id, wake)
  }
  update(owner: string, id: string, change: (task: TaskRecord) => void | false): Promise<TaskRecord | undefined> {
    return this.run(() => this.bodies.change(owner, id, change))
  }
  private async readOwned(owner: string, id: string): Promise<TaskRecord | undefined> {
    const task = await this.bodies.current(owner, id)
    return task?.owner === owner ? this.bodies.read(task) : undefined
  }
  get(owner: string, id: string): Promise<TaskRecord | undefined> {
    return this.run(() => this.readOwned(owner, id))
  }
  // A completion between two independent reads would be sent before the new
  // stream exists. Install it in the same queue slot as the initial snapshot.
  subscribe<T>(owner: string, ids: readonly string[], open: (tasks: TaskRecord[]) => T): Promise<T> {
    return this.run(async () => {
      const tasks: TaskRecord[] = []
      for (const id of new Set(ids)) {
        const task = await this.readOwned(owner, id)
        if (task) tasks.push(task)
      }
      return open(tasks)
    })
  }
  // A permission check must never load a completed result from disk. The
  // second check only needs liveness, even for a multi-megabyte command.
  permissionSnapshot(owner: string, id: string, includeInput: boolean) {
    return this.run(async () => {
      const task = await this.bodies.current(owner, id)
      if (
        task?.owner !== owner ||
        task.status !== 'working' ||
        !task.delivered ||
        task.cancelRequested ||
        !(this.now() < taskDeadline(task, this.now()))
      )
        return
      return { toolName: task.toolName, input: includeInput ? structuredClone(task.input) : undefined }
    })
  }
  hasWorkingOwner(owner: string): boolean {
    return this.ledger.isActive(owner)
  }
  workingIds(owner: string, ids: readonly string[]): Promise<Set<string>> {
    return this.run(async () => {
      const active = new Set<string>()
      for (const id of ids) {
        const task = this.ledger.records.get(id)
        if (task?.owner === owner && taskPending(task)) active.add(id)
      }
      return active
    })
  }
  working(): Promise<TaskRecord[]> {
    return this.run(async () =>
      [...this.ledger.records.values()].filter(taskPending).map((task) => structuredClone(task)),
    )
  }
  // Project metadata without copying retained result bodies on every UI poll.
  commands(owner: string) {
    return this.run(async () => {
      const rows: ReturnType<typeof commandRow>[] = []
      for (const id of this.ledger.owned(owner)) {
        const task = this.ledger.records.get(id)
        if (task?.owner === owner && !task.hiddenFromCommands) rows.push(commandRow(task))
      }
      return rows
    })
  }
  clearCommands(owner: string): Promise<void> {
    return this.run(async () => {
      for (const task of this.ledger.records.values()) {
        if (task.owner !== owner || taskPending(task) || task.hiddenFromCommands) continue
        await this.bodies.store({ ...(await this.bodies.read(task)), hiddenFromCommands: true })
      }
    })
  }
  offer(owner: string, id: string, executorId: string, send: (task: TaskRecord) => void): Promise<void> {
    return this.run(() => this.delivery.offer(owner, id, executorId, send))
  }
  offerLegacy(owner: string, id: string, send: (task: TaskRecord) => boolean): Promise<void> {
    return this.run(() => this.delivery.offerLegacy(owner, id, send))
  }
  settle(...outcome: Parameters<TaskDelivery['settle']>): Promise<TaskRecord | undefined> {
    return this.run(() => this.delivery.settle(...outcome))
  }
  /** Called by the HTTP consumer boundary, never by response enqueueing. */
  issue(owner: string, id: string, releaseResult = false): Promise<void> {
    return this.run(() => this.delivery.issue(owner, id, releaseResult))
  }
  acknowledgeOutcome(owner: string, id: string, executorId: string): Promise<boolean> {
    return this.run(() => this.delivery.acknowledgeOutcome(owner, id, executorId))
  }
  acknowledgesRetired(owner: string, id: string, executorId: string): Promise<boolean> {
    return this.run(() => this.markers.hasReceipt(owner, id, executorId))
  }
}
