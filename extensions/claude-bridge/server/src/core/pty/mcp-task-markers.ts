// Empty files beside the task records: whose capacity a task takes, whether it
// released it, and the proof an executor is owed for an evicted outcome. They
// survive a record that cannot be read.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { errorLog } from '../logging'
import { awaitBoth, unlinkIfPresent } from './mcp-task-files'
import type { TaskMaintenance } from './mcp-task-maintenance'
import type { TaskRecord } from './mcp-task-record'

export class TaskMarkers {
  /** Task id to the hash of its owner. */
  private owners = new Map<string, string>()
  private settled = new Set<string>()
  constructor(
    private directory: string,
    private maintenance: TaskMaintenance,
  ) {}
  /** Takes over the markers found in the directory at start. */
  adopt(names: readonly string[]): void {
    for (const name of names) {
      const owner = /^([a-f0-9-]{36})\.([a-f0-9]{64})\.(owner|settled)$/.exec(name)
      if (!owner) continue
      this.owners.set(owner[1]!, owner[2]!)
      if (owner[3] === 'settled') this.settled.add(owner[1]!)
    }
  }
  /** Markers whose record file is gone are removed. */
  dropOrphans(records: ReadonlySet<string>): void {
    for (const id of this.owners.keys()) {
      if (records.has(`${id}.json`)) continue
      this.maintenance.schedule(id, () => this.remove(id))
    }
  }
  /** Capacity held by records that could not be read yet: all of it, and what is known to be the owner's. */
  heldBy(unread: ReadonlySet<string>, owner: string): { all: number; own: number } {
    const working = [...unread].filter((name) => !this.settled.has(name.slice(0, -5)))
    const hash = this.ownerHash(owner)
    return { all: working.length, own: working.filter((name) => this.owners.get(name.slice(0, -5)) === hash).length }
  }
  has(id: string): boolean {
    return this.owners.has(id)
  }
  /** Whether the markers of a recovered task do not say yet what its record says. */
  isBehind(task: TaskRecord): boolean {
    return !this.owners.has(task.taskId) || (task.status !== 'working' && !this.settled.has(task.taskId))
  }
  private ownerHash(owner: string): string {
    return createHash('sha256').update(owner).digest('hex')
  }
  async reserve(task: TaskRecord): Promise<void> {
    const hash = this.ownerHash(task.owner)
    const known = this.owners.get(task.taskId)
    if (known) {
      if (known !== hash) throw new Error('Task owner reservation mismatch')
      return
    }
    const file = path.join(this.directory, `${task.taskId}.${hash}.owner`)
    try {
      await this.write(file, 'w')
    } catch (error) {
      // The path is known before the in-memory reservation exists.
      await unlinkIfPresent(file).catch((cleanupError) => {
        errorLog('Task reservation rollback failed', { file, error: String(cleanupError) })
        this.maintenance.schedule(file, async () => {
          await unlinkIfPresent(file)
        })
      })
      throw error
    }
    this.owners.set(task.taskId, hash)
  }
  /** Makes the markers say what the task's record says. */
  async repair(task: TaskRecord): Promise<void> {
    await this.reserve(task)
    if (task.status === 'working' || this.settled.has(task.taskId)) return
    const prefix = path.join(this.directory, `${task.taskId}.${this.ownerHash(task.owner)}`)
    try {
      await fs.rename(prefix + '.owner', prefix + '.settled')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      // A previous rename may have succeeded before directory sync failed.
      await fs.stat(prefix + '.settled')
    }
    await this.syncDirectory()
    this.settled.add(task.taskId)
  }
  async remove(id: string): Promise<void> {
    const hash = this.owners.get(id)
    if (!hash) return
    for (const suffix of ['owner', 'settled'])
      await unlinkIfPresent(path.join(this.directory, `${id}.${hash}.${suffix}`))
    this.owners.delete(id)
    this.settled.delete(id)
  }
  private receiptPath(owner: string, id: string, executorId: string): string {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid task receipt identity')
    const hash = createHash('sha256')
      .update(JSON.stringify([owner, executorId]))
      .digest('hex')
    return path.join(this.directory, `${id}.${hash}.receipt`)
  }
  async addReceipt(owner: string, id: string, executorId: string): Promise<void> {
    await this.write(this.receiptPath(owner, id, executorId), 'a')
  }
  async hasReceipt(owner: string, id: string, executorId: string): Promise<boolean> {
    try {
      await fs.stat(this.receiptPath(owner, id, executorId))
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
  }
  /** False when there was none. */
  removeReceipt(owner: string, id: string, executorId: string): Promise<boolean> {
    return unlinkIfPresent(this.receiptPath(owner, id, executorId))
  }
  // Empty markers have no pending payload writes once open completes.
  private async write(file: string, flags: 'a' | 'w'): Promise<void> {
    const handle = await fs.open(file, flags, 0o600)
    try {
      await awaitBoth(handle.sync(), this.syncDirectory())
    } finally {
      await handle.close()
    }
  }
  /** Makes renames and unlinks durable. Windows has no fsync of a directory. */
  async syncDirectory(): Promise<void> {
    if (process.platform !== 'win32') {
      const directory = await fs.open(this.directory, 'r')
      try {
        await directory.sync()
      } finally {
        await directory.close()
      }
    }
  }
}
