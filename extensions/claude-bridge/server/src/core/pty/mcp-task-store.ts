// Durable task owner. Serialized, bounded admission and atomic settlement happen
// before HTTP handles / WS acknowledgements; transport loss never repeats a tool.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { TaskAdmissionError, TaskPersistenceQueueError } from './mcp-task-admission'
import { McpTaskIssuedIndex } from './mcp-task-issued-index'
import { errorLog } from '../logging'

// Sized for one server's ceiling of about 50 Bridge sessions. Commands run on the
// users' machines, so a working task costs the server only its record.
const SESSION_CEILING = 50
export const TASK_LIMITS = {
  activePerOwner: 8,
  active: SESSION_CEILING * 8,
  retained: 2048,
  perOwner: 256,
  // Includes worst-case reservations for 400 working results plus the old
  // 128 MiB store on upgrade. Terminal payloads are not held in the RAM index.
  bytes: 512 * 1024 * 1024,
  resultBytes: 512 * 1024,
  inputBytes: 64 * 1024,
  ttlMs: 86_400_000,
  executionMs: 1_800_000,
  backgroundExecutionMs: 86_340_000, // Leave cancellation grace before the 24-hour retention expires.
  // A foreground command that settles within this window answers inline, like
  // native Bash's default 2-minute timeout; only longer runs stay a task.
  foregroundGraceMs: 120_000,
  queued: 1024,
}
export interface TaskRecord {
  taskId: string
  owner: string
  toolName: string
  input: Record<string, unknown>
  status: 'working' | 'indeterminate' | 'completed' | 'failed' | 'cancelled'
  createdAt: string
  lastUpdatedAt: string
  ttlMs: number
  pollIntervalMs: number
  executionDeadlineMs?: number
  background?: boolean
  command?: string
  description?: string
  hiddenFromCommands?: boolean
  cancelRequested?: boolean
  delivered?: boolean
  /** A legacy host's command is being sent: set before the send, cleared after it. */
  legacySending?: boolean
  delivery?: { executorId: string; accepted?: boolean; uncertain?: boolean; outcomeAcknowledged?: boolean }
  resultIssuedAt?: string
  resultFetchedAt?: string
  result?: Record<string, unknown>
  error?: { code: number; message: string }
}
export function taskView(task: TaskRecord): Record<string, unknown> {
  const {
    owner: _owner,
    input: _input,
    toolName: _tool,
    delivered: _delivered,
    legacySending: _sending,
    delivery: _delivery,
    resultIssuedAt: _issued,
    resultFetchedAt: _fetched,
    executionDeadlineMs: _deadline,
    background: _background,
    command: _command,
    description: _description,
    hiddenFromCommands: _hidden,
    ...view
  } = task
  return {
    ...view,
    ...(task.status === 'indeterminate'
      ? { statusMessage: 'Executor restarted before recording an outcome; execution remains unresolved.' }
      : {}),
  }
}

export function taskPending(task: TaskRecord): boolean {
  return task.status === 'working' || task.status === 'indeterminate'
}

export function taskDeadline(task: TaskRecord): number {
  return task.executionDeadlineMs ?? Date.parse(task.createdAt) + TASK_LIMITS.executionMs
}

export class McpTaskStore {
  private records = new Map<string, TaskRecord>()
  private sizes = new Map<string, number>()
  private owners = new Map<string, Set<string>>()
  private issued = new McpTaskIssuedIndex()
  private activeOwners = new Map<string, number>()
  private activeCount = 0
  private bytes = 0
  private inlineCounts = new Map<string, number>()
  private nextExpiry = Infinity
  private tail: Promise<unknown> = Promise.resolve()
  private queued = 0
  private loaded = false
  private unreadable = new Set<string>()
  private reservationOwners = new Map<string, string>()
  private settledReservations = new Set<string>()
  private pendingDeletion = new Set<string>()
  private retiring = new Map<string, TaskRecord>()
  private pendingPublication = new Set<string>()
  // Maintenance never runs in the request serialization tail. In particular a
  // stuck repair for one owner cannot hold another owner's reads hostage.
  private maintenance = new Map<string, () => Promise<void>>()
  private maintaining = false
  private scheduleMaintenance(key: string, work: () => Promise<void>): void {
    this.maintenance.set(key, work)
    if (this.maintaining) return
    this.maintaining = true
    const timer = setTimeout(async () => {
      await this.maintain()
    }, 100)
    timer.unref()
  }
  private async maintain(): Promise<void> {
    for (const [key, work] of this.maintenance) {
      try {
        await work()
        if (this.maintenance.get(key) === work) this.maintenance.delete(key)
      } catch (error) {
        errorLog('Task metadata maintenance failed; will retry', { key, error: String(error) })
      }
    }
    this.maintaining = false
    const next = this.maintenance.entries().next().value
    if (next) this.scheduleMaintenance(next[0], next[1])
  }
  private inlineOwners = new Map<string, string>()
  /** Full records kept only in memory: a foreground command that settles
   *  within the grace window never touches the disk. `persist` writes one when
   *  it becomes a background task. */
  private memory = new Map<string, TaskRecord>()
  /** Waiters for a record leaving `working`, woken right after the record is saved. */
  private settledWaiters = new Map<string, Set<() => void>>()
  constructor(
    private directory: string,
    private now = Date.now,
  ) {}

  private run<T>(work: () => Promise<T>): Promise<T> {
    if (this.queued >= TASK_LIMITS.queued) return Promise.reject(new TaskPersistenceQueueError())
    this.queued++
    const result = this.tail.then(async () => {
      await this.load()
      await this.expire()
      return work()
    })
    this.tail = result
      .catch(() => {})
      .finally(() => {
        this.queued--
      })
    return result
  }
  private async load(): Promise<void> {
    if (!this.loaded) {
      await fs.mkdir(this.directory, { recursive: true, mode: 0o700 })
      for (const name of await fs.readdir(this.directory)) {
        if (/^[a-f0-9-]{36}\.json$/.test(name)) this.unreadable.add(name)
        const owner = /^([a-f0-9-]{36})\.([a-f0-9]{64})\.(owner|settled)$/.exec(name)
        if (owner) {
          this.reservationOwners.set(owner[1]!, owner[2]!)
          if (owner[3] === 'settled') this.settledReservations.add(owner[1]!)
        }
      }
      this.loaded = true
      for (const id of this.reservationOwners.keys()) {
        if (this.unreadable.has(`${id}.json`)) continue
        this.scheduleMaintenance(id, () => this.removeOwner(id))
      }
    }
    const recoveredOwners = new Set<string>()
    const recoveredIssued: [string, string][] = []
    for (const name of this.unreadable) {
      const file = path.join(this.directory, name)
      let size: number
      let text: string
      let task: TaskRecord
      try {
        size = (await fs.stat(file)).size
        text = size > TASK_LIMITS.resultBytes + TASK_LIMITS.inputBytes + 8192 ? '' : await fs.readFile(file, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          this.unreadable.delete(name)
          continue
        }
        // Unreadable is not corrupt. Retain the original name and retry on the
        // next operation, without preventing healthy neighbours from running.
        errorLog('Task record read failed; will retry', { file, error: String(error) })
        continue
      }
      try {
        if (size > TASK_LIMITS.resultBytes + TASK_LIMITS.inputBytes + 8192)
          throw new Error('Task storage byte capacity exceeded')
        task = JSON.parse(text) as TaskRecord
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
      } catch (error) {
        errorLog('Task record unavailable; isolating from delivery', { file, error: String(error) })
        try {
          await fs.rename(file, file + '.invalid')
          this.unreadable.delete(name)
          await this.removeOwner(name.slice(0, -5))
        } catch (quarantineError) {
          errorLog('Task record quarantine failed; retained for retry after restart', {
            file,
            error: String(quarantineError),
          })
        }
        continue
      }
      if (task.legacySending) {
        // Stopped between recording a legacy delivery and its send: whether
        // the host received the command is unknowable and it cannot be
        // replayed, so the outcome is unresolved now, not at the deadline.
        delete task.legacySending
        if (task.status === 'working') task.status = 'indeterminate'
      }
      if (task.status !== 'working' && this.now() >= Date.parse(task.lastUpdatedAt) + task.ttlMs) {
        this.retiring.set(task.taskId, task)
        this.pendingDeletion.add(task.taskId)
        this.unreadable.delete(name)
        continue
      }
      try {
        // Re-admit live work, but never make a readable result depend on an
        // auxiliary metadata write (including upgrades from legacy JSON).
        if (task.status === 'working') {
          if (
            this.activeCount + this.inlineOwners.size >= TASK_LIMITS.active ||
            (this.activeOwners.get(task.owner) ?? 0) + (this.inlineCounts.get(task.owner) ?? 0) >=
              TASK_LIMITS.activePerOwner
          )
            throw new TaskAdmissionError('active_owner')
        }
        this.index(task, size, false)
        if (!taskPending(task) && task.resultIssuedAt) recoveredIssued.push([task.taskId, task.resultIssuedAt])
        recoveredOwners.add(task.owner)
        this.unreadable.delete(name)
        this.scheduleMaintenance(task.taskId, async () => {
          const current = this.records.get(task.taskId)
          if (current) await this.repairReservation(current)
        })
      } catch (error) {
        errorLog('Task recovery admission deferred; will retry', { file, error: String(error) })
      }
    }
    this.issued.restore(recoveredIssued)
    // Directory enumeration is unrelated to admission order. Rebuild the owner
    // order only when recovering records, never on the ordinary admission path.
    for (const owner of recoveredOwners) {
      const ids = [...this.owners.get(owner)!]
      ids.sort((a, b) => this.records.get(a)!.createdAt.localeCompare(this.records.get(b)!.createdAt))
      this.owners.set(owner, new Set(ids))
    }
  }
  private async expire(): Promise<void> {
    if (this.now() >= this.nextExpiry) {
      this.nextExpiry = Infinity
      for (const [id, task] of this.records) {
        if (task.status === 'working') continue
        const expires = Date.parse(task.lastUpdatedAt) + task.ttlMs
        if (this.now() < expires) {
          this.nextExpiry = Math.min(this.nextExpiry, expires)
          continue
        }
        this.memory.delete(id)
        this.retiring.set(id, task)
        this.unindex(id)
        this.wake(id)
        this.pendingDeletion.add(id)
      }
    }
    for (const id of this.pendingDeletion) {
      try {
        await this.remove(id)
        this.pendingDeletion.delete(id)
      } catch (error) {
        errorLog('Task expiry failed; will retry', { taskId: id, error: String(error) })
      }
    }
  }
  private async remove(id: string): Promise<void> {
    const task = this.records.get(id) ?? this.retiring.get(id)
    // Eviction releases payload capacity, not the executor's right to obtain
    // its lost ACK. Keep a small durable proof until the executor confirms it.
    if (task?.delivery && !taskPending(task) && !task.delivery.outcomeAcknowledged) {
      const handle = await fs.open(this.receiptPath(task.owner, id, task.delivery.executorId), 'a', 0o600)
      try {
        await handle.sync()
      } finally {
        await handle.close()
      }
      await this.syncDirectory()
    }
    if (!this.memory.delete(id))
      await fs.unlink(path.join(this.directory, `${id}.json`)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
    this.unindex(id)
    this.retiring.delete(id)
    this.wake(id)
    try {
      await this.removeOwner(id)
    } catch (error) {
      this.pendingDeletion.add(id)
      errorLog('Removed task reservation cleanup failed; will retry', { taskId: id, error: String(error) })
      throw error
    }
  }
  private receiptPath(owner: string, id: string, executorId: string): string {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid task receipt identity')
    const hash = createHash('sha256')
      .update(JSON.stringify([owner, executorId]))
      .digest('hex')
    return path.join(this.directory, `${id}.${hash}.receipt`)
  }
  acknowledgesRetired(owner: string, id: string, executorId: string): Promise<boolean> {
    return this.run(async () => {
      try {
        await fs.stat(this.receiptPath(owner, id, executorId))
        return true
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
        throw error
      }
    })
  }
  acknowledgeOutcome(owner: string, id: string, executorId: string): Promise<boolean> {
    return this.run(async () => {
      const previous = this.records.get(id)
      if (previous) {
        if (previous.owner !== owner || taskPending(previous) || previous.delivery?.executorId !== executorId)
          return false
        if (!previous.delivery.outcomeAcknowledged) {
          const task = await this.read(previous)
          task.delivery!.outcomeAcknowledged = true
          await this.store(task)
        }
      }
      // Also remove a proof left by a failed payload deletion. ENOENT makes a
      // repeated confirmation safe when the final receipt ACK itself was lost.
      await fs.unlink(this.receiptPath(owner, id, executorId)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
      await this.syncDirectory()
      return true
    })
  }
  /** Check and send in the settlement tail: an old snapshot must never offer
   * execution after the final ACK has allowed the host to forget its receipt. */
  offer(owner: string, id: string, executorId: string, send: (task: TaskRecord) => void): Promise<void> {
    return this.run(async () => {
      const previous = this.records.get(id)
      if (
        !previous ||
        previous.owner !== owner ||
        !taskPending(previous) ||
        (previous.delivered && !previous.delivery) ||
        (previous.delivery && previous.delivery.executorId !== executorId)
      )
        return
      let task = previous
      if (!previous.delivery) {
        task = { ...previous, delivered: true, delivery: { executorId } }
        await this.store(task)
      }
      send(structuredClone(task))
    })
  }
  /** Legacy hosts accept server-owned Tasks, but cannot deduplicate replays. */
  offerLegacy(owner: string, id: string, send: (task: TaskRecord) => boolean): Promise<void> {
    return this.run(async () => {
      const previous = this.records.get(id)
      if (!previous || previous.owner !== owner || !taskPending(previous) || previous.delivered) return
      // A legacy host cannot deduplicate a replay, so the command is recorded
      // as delivered before the send. The marker tells a restart that the
      // process stopped around the send, where only the host knows the outcome.
      const sending = { ...previous, delivered: true, legacySending: true }
      await this.store(sending)
      const sent = send(structuredClone(sending))
      const { legacySending: _sending, ...task } = sending
      await this.store(sent ? task : { ...task, delivered: false })
    })
  }
  private metadata(task: TaskRecord): TaskRecord {
    const { result, ...metadata } = task
    return {
      ...metadata,
      ...(result ? { result: { isError: result.isError, exitCode: result.exitCode } } : {}),
    }
  }
  private async read(task: TaskRecord): Promise<TaskRecord> {
    const held = this.memory.get(task.taskId)
    if (held) return structuredClone(held)
    if (task.status !== 'completed' || !task.result) return structuredClone(task)
    return JSON.parse(await fs.readFile(path.join(this.directory, `${task.taskId}.json`), 'utf8')) as TaskRecord
  }
  private cost(task: TaskRecord, size: number): number {
    // Input is released on settlement, but the full original command is retained.
    const maximumRecord = TASK_LIMITS.resultBytes + TASK_LIMITS.inputBytes + 8192
    return taskPending(task) ? Math.max(size, maximumRecord) : size + (task.resultIssuedAt ? 0 : 128)
  }
  private accountedBytes(): number {
    return this.bytes
  }
  /** Retention counts are cleanup targets, not admission limits. Only outcomes
   * delivered to a client can be evicted; internal reads and executor
   * acknowledgements do not grant that permission. */
  private async reclaimIssued(incoming: TaskRecord): Promise<void> {
    const reservation = this.cost(incoming, Buffer.byteLength(JSON.stringify(incoming)))
    const globalPressure = () =>
      this.records.size >= TASK_LIMITS.retained || this.bytes + reservation > TASK_LIMITS.bytes
    const ownerPressure = () => (this.owners.get(incoming.owner)?.size ?? 0) >= TASK_LIMITS.perOwner
    if (!globalPressure() && !ownerPressure()) return
    const evict = async (id: string) => {
      try {
        await this.remove(id)
      } catch (error) {
        errorLog('Issued task eviction failed; retained for retry', { taskId: id, error: String(error) })
      }
    }
    // Owner pressure visits only that owner's records; global pressure uses a
    // separate issuance index, including bodies belonging to other owners.
    if (ownerPressure())
      for (const id of this.owners.get(incoming.owner) ?? []) {
        if (!ownerPressure()) break
        if (this.issued.has(id)) await evict(id)
      }
    if (globalPressure())
      for (const id of this.issued.keys()) {
        if (!globalPressure()) break
        await evict(id)
      }
  }
  /** Called by the HTTP consumer boundary, never by response enqueueing. */
  issue(owner: string, id: string, releaseResult = false): Promise<void> {
    return this.run(async () => {
      const previous = this.records.get(id)
      if (!previous || previous.owner !== owner || taskPending(previous)) return
      if (previous.resultIssuedAt && !releaseResult) return
      const task = await this.read(previous)
      task.resultIssuedAt ??= new Date(this.now()).toISOString()
      delete task.resultFetchedAt
      await this.store(releaseResult ? this.metadata(task) : task)
    })
  }
  private checkActive(owner: string): void {
    // Owner reservations survive payload read failures. Legacy unknown owners
    // reserve global capacity; their later recovery must pass admission again.
    const unknownRecords = [...this.unreadable].filter((name) => !this.settledReservations.has(name.slice(0, -5)))
    const unknown = unknownRecords.length
    const ownerHash = this.ownerHash(owner)
    const unknownOwner = unknownRecords.filter(
      (name) => this.reservationOwners.get(name.slice(0, -5)) === ownerHash,
    ).length
    if (this.activeCount + this.inlineOwners.size + unknown >= TASK_LIMITS.active)
      throw new TaskAdmissionError('active_global')
    if (
      (this.activeOwners.get(owner) ?? 0) + (this.inlineCounts.get(owner) ?? 0) + unknownOwner >=
      TASK_LIMITS.activePerOwner
    )
      throw new TaskAdmissionError('active_owner')
  }
  // Ordinary SSE calls cannot bypass working limits when durable retention is full.
  // Their leases are process-local, just like the existing ordinary request path.
  acquireInline(owner: string): Promise<() => void> {
    return this.run(async () => {
      this.checkActive(owner)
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
    })
  }
  /** Byte size of `task`, checked against the retained-bytes limit. */
  private admit(task: TaskRecord, text: string): number {
    const size = Buffer.byteLength(text)
    const previous = this.records.get(task.taskId)
    const previousCost = previous ? this.cost(previous, this.sizes.get(task.taskId)!) : 0
    if (this.accountedBytes() - previousCost + this.cost(task, size) > TASK_LIMITS.bytes)
      throw new TaskAdmissionError('retained_bytes')
    return size
  }
  private index(task: TaskRecord, size: number, indexIssued = true): void {
    const issued = !taskPending(task) && task.resultIssuedAt
    this.unindex(task.taskId, this.records.get(task.taskId)?.owner === task.owner, !!issued)
    this.records.set(task.taskId, this.metadata(task))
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
  private unindex(id: string, preserveOwner = false, preserveIssued = false): void {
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
  /** Keeps a record that is not on disk in memory; any other goes to disk. */
  private async store(task: TaskRecord): Promise<void> {
    if (this.memory.has(task.taskId)) this.hold(task)
    else await this.save(task)
  }
  private hold(task: TaskRecord): void {
    const size = this.admit(task, JSON.stringify(task))
    this.memory.set(task.taskId, task)
    this.index(task, size)
  }
  private async save(task: TaskRecord): Promise<void> {
    const text = JSON.stringify(task)
    const size = this.admit(task, text)
    const file = path.join(this.directory, `${task.taskId}.json`)
    const temporary = file + '.tmp'
    const newReservation = !this.reservationOwners.has(task.taskId)
    let published = false
    try {
      await this.reserveOwner(task)
      const handle = await fs.open(temporary, 'w', 0o600)
      try {
        await handle.writeFile(text)
        await handle.sync()
      } finally {
        await handle.close()
      }
      await fs.rename(temporary, file)
      published = true
      // POSIX rename durability needs the directory entry flushed as well.
      await this.syncDirectory()
    } finally {
      await fs.unlink(temporary).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
      if (!published && newReservation) await this.removeOwner(task.taskId)
    }
    // The result is readable even if auxiliary metadata fails. The caller does
    // not acknowledge settlement until the durable capacity release succeeds.
    this.index(task, size)
    if (task.status !== 'working') await this.repairReservation(task)
  }
  private ownerHash(owner: string): string {
    return createHash('sha256').update(owner).digest('hex')
  }
  private async reserveOwner(task: TaskRecord): Promise<void> {
    const hash = this.ownerHash(task.owner)
    const known = this.reservationOwners.get(task.taskId)
    if (known) {
      if (known !== hash) throw new Error('Task owner reservation mismatch')
      return
    }
    const file = path.join(this.directory, `${task.taskId}.${hash}.owner`)
    try {
      const handle = await fs.open(file, 'w', 0o600)
      try {
        await handle.sync()
      } finally {
        await handle.close()
      }
      await this.syncDirectory()
    } catch (error) {
      // The path is known before the in-memory reservation exists.
      await fs.unlink(file).catch((cleanupError: NodeJS.ErrnoException) => {
        if (cleanupError.code !== 'ENOENT') {
          errorLog('Task reservation rollback failed', { file, error: String(cleanupError) })
          this.scheduleMaintenance(file, async () => {
            await fs.unlink(file).catch((retryError: NodeJS.ErrnoException) => {
              if (retryError.code !== 'ENOENT') throw retryError
            })
          })
        }
      })
      throw error
    }
    this.reservationOwners.set(task.taskId, hash)
  }
  private async syncDirectory(): Promise<void> {
    if (process.platform !== 'win32') {
      const directory = await fs.open(this.directory, 'r')
      try {
        await directory.sync()
      } finally {
        await directory.close()
      }
    }
  }
  private async repairReservation(task: TaskRecord): Promise<void> {
    await this.reserveOwner(task)
    if (task.status === 'working' || this.settledReservations.has(task.taskId)) return
    const prefix = path.join(this.directory, `${task.taskId}.${this.ownerHash(task.owner)}`)
    try {
      await fs.rename(prefix + '.owner', prefix + '.settled')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      // A previous rename may have succeeded before directory sync failed.
      await fs.stat(prefix + '.settled')
    }
    await this.syncDirectory()
    this.settledReservations.add(task.taskId)
  }
  private async removeOwner(id: string): Promise<void> {
    const hash = this.reservationOwners.get(id)
    if (!hash) return
    for (const suffix of ['owner', 'settled'])
      await fs.unlink(path.join(this.directory, `${id}.${hash}.${suffix}`)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
    this.reservationOwners.delete(id)
    this.settledReservations.delete(id)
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
      this.checkActive(owner)
      const timestamp = new Date(this.now()).toISOString()
      const task: TaskRecord = {
        taskId: randomUUID(),
        owner,
        toolName,
        input,
        status: 'working',
        createdAt: timestamp,
        lastUpdatedAt: timestamp,
        ttlMs: TASK_LIMITS.ttlMs,
        pollIntervalMs: 2000,
        background: input.run_in_background === true,
        command: typeof input.command === 'string' ? input.command.slice(0, 512) : toolName,
        description: typeof input.description === 'string' ? input.description.slice(0, 1024) : undefined,
        executionDeadlineMs:
          this.now() + (input.run_in_background === true ? TASK_LIMITS.backgroundExecutionMs : TASK_LIMITS.executionMs),
      }
      await this.reclaimIssued(task)
      if (options.durable === false) this.hold(task)
      else await this.save(task)
      return structuredClone(task)
    })
  }
  /** Writes an in-memory task to disk after applying `change`, so it survives a
   *  server restart from then on. A task already on disk is just updated. */
  persist(owner: string, id: string, change: (task: TaskRecord) => void): Promise<TaskRecord | undefined> {
    return this.run(async () => {
      const held = this.memory.get(id)
      if (!held || held.owner !== owner) return this.change(owner, id, change)
      const task = structuredClone(held)
      if (task.status === 'working') {
        change(task)
        task.lastUpdatedAt = new Date(this.now()).toISOString()
      }
      this.memory.delete(id)
      try {
        await this.save(task)
      } catch (error) {
        this.memory.set(id, held)
        throw error
      }
      return structuredClone(task)
    })
  }
  /** Drops the result body of a settled in-memory task once it was returned
   *  inline; its metadata stays listed until the record expires. */
  release(owner: string, id: string): Promise<void> {
    return this.run(async () => {
      const held = this.memory.get(id)
      if (held?.owner === owner && held.status !== 'working') this.memory.set(id, this.metadata(held))
    })
  }
  /** Whether the task's record is on disk (false for an in-memory or unknown task). */
  isDurable(id: string): boolean {
    return this.records.has(id) && !this.memory.has(id)
  }
  get(owner: string, id: string): Promise<TaskRecord | undefined> {
    return this.run(async () => {
      const task = this.records.get(id)
      return task?.owner === owner ? this.read(task) : undefined
    })
  }
  hasWorkingOwner(owner: string): boolean {
    return (this.activeOwners.get(owner) ?? 0) > 0
  }
  working(): Promise<TaskRecord[]> {
    return this.run(async () => [...this.records.values()].filter(taskPending).map((task) => structuredClone(task)))
  }
  // Project metadata without copying retained result bodies on every UI poll.
  commands(owner: string): Promise<TaskRecord[]> {
    return this.run(async () =>
      [...this.records.values()]
        .filter((task) => task.owner === owner && !task.hiddenFromCommands)
        .map(({ result, ...task }) => ({
          ...structuredClone(task),
          result: result ? { isError: result.isError, exitCode: result.exitCode } : undefined,
        })),
    )
  }
  clearCommands(owner: string): Promise<void> {
    return this.run(async () => {
      for (const task of this.records.values()) {
        if (task.owner !== owner || taskPending(task) || task.hiddenFromCommands) continue
        await this.store({
          ...(await this.read(task)),
          hiddenFromCommands: true,
        })
      }
    })
  }
  update(owner: string, id: string, change: (task: TaskRecord) => void | false): Promise<TaskRecord | undefined> {
    return this.run(() => this.change(owner, id, change))
  }
  private async change(
    owner: string,
    id: string,
    change: (task: TaskRecord) => void | false,
  ): Promise<TaskRecord | undefined> {
    const previous = this.records.get(id)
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
  settle(
    owner: string,
    id: string,
    result: unknown,
    denied?: string,
    executorId?: string,
    publish?: (task: TaskRecord) => void,
  ): Promise<TaskRecord | undefined> {
    return this.run(async () => {
      const previous = this.records.get(id)
      if (!previous || previous.owner !== owner || (previous.delivery && previous.delivery.executorId !== executorId))
        return undefined
      if (taskPending(previous)) this.pendingPublication.add(id)
      if (!taskPending(previous) && !this.memory.has(id)) {
        // Retry the durability boundary even when JSON was published by an
        // earlier attempt. An ACK can never precede this marker's sync.
        await this.repairReservation(previous)
      }
      const settled = await this.change(owner, id, (task) => {
        if (denied) {
          task.status = 'failed'
          task.error = { code: -32000, message: denied.slice(0, 1024) }
          task.input = {}
          return
        }
        let normalized =
          result &&
          typeof result === 'object' &&
          !Array.isArray(result) &&
          Array.isArray((result as Record<string, unknown>).content)
            ? (result as Record<string, unknown>)
            : {
                content: [
                  {
                    type: 'text',
                    text: typeof result === 'string' ? result : (JSON.stringify(result) ?? ''),
                  },
                ],
              }
        if (Buffer.byteLength(JSON.stringify(normalized)) > TASK_LIMITS.resultBytes)
          normalized = {
            isError: normalized.isError,
            exitCode: normalized.exitCode,
            outputTruncated: true,
            content: [
              {
                type: 'text',
                text: 'Tool result exceeded task storage limit; narrow the command output.',
              },
            ],
          }
        task.status = 'completed'
        task.result = { ...normalized, resultType: 'complete' }
        task.input = {}
      })
      if (settled && this.pendingPublication.has(id)) {
        publish?.(settled)
        this.pendingPublication.delete(id)
      }
      return settled
    })
  }
}
