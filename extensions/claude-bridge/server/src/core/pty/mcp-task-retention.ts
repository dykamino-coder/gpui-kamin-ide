// Which finished tasks leave the store, and when: their time is over, or
// their room is needed and a client already has their outcome.
import { errorLog } from '../logging'
import type { TaskBodies } from './mcp-task-bodies'
import type { TaskLedger } from './mcp-task-ledger'
import { TASK_LIMITS, type TaskRecord } from './mcp-task-record'

export class TaskRetention {
  constructor(
    private now: () => number,
    private ledger: TaskLedger,
    private bodies: TaskBodies,
  ) {}
  async expire(): Promise<void> {
    if (this.now() >= this.ledger.nextExpiry) {
      this.ledger.nextExpiry = Infinity
      for (const task of this.ledger.records.values()) {
        if (task.status === 'working') continue
        const expires = Date.parse(task.lastUpdatedAt) + task.ttlMs
        if (this.now() < expires) this.ledger.nextExpiry = Math.min(this.ledger.nextExpiry, expires)
        else this.bodies.retire(task)
      }
    }
    await this.bodies.removeRetired()
  }
  /** Retention counts are cleanup targets, not admission limits. Only outcomes
   * delivered to a client can be evicted; internal reads and executor
   * acknowledgements do not grant that permission. */
  async makeRoom(incoming: TaskRecord): Promise<void> {
    const { ledger } = this
    const reservation = ledger.cost(incoming, Buffer.byteLength(JSON.stringify(incoming)))
    const globalPressure = () =>
      ledger.records.size >= TASK_LIMITS.retained || ledger.bytes + reservation > TASK_LIMITS.bytes
    const ownerPressure = () => ledger.owned(incoming.owner).size >= TASK_LIMITS.perOwner
    if (!globalPressure() && !ownerPressure()) return
    const evict = async (id: string) => {
      try {
        await this.bodies.remove(id)
      } catch (error) {
        errorLog('Issued task eviction failed; retained for retry', { taskId: id, error: String(error) })
      }
    }
    // Owner pressure visits only that owner's records; global pressure uses a
    // separate issuance index, including bodies belonging to other owners.
    if (ownerPressure())
      for (const id of ledger.owned(incoming.owner)) {
        if (!ownerPressure()) break
        if (ledger.issued.has(id)) await evict(id)
      }
    if (globalPressure())
      for (const id of ledger.issued.keys()) {
        if (!globalPressure()) break
        await evict(id)
      }
  }
}
