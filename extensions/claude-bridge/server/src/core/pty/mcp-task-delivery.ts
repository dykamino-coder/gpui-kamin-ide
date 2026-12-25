// A task between the store and its executor: what is offered, what comes back,
// and the acknowledgement that lets either side forget it. The store runs each
// of these alone, in its request queue.
import type { TaskBodies } from './mcp-task-bodies'
import type { TaskMarkers } from './mcp-task-markers'
import { taskPending, TASK_LIMITS, type TaskRecord } from './mcp-task-record'
import { taskResult } from './mcp-task-result'

export class TaskDelivery {
  /** Settled tasks whose outcome was not published yet. */
  private unpublished = new Set<string>()
  constructor(
    private now: () => number,
    private bodies: TaskBodies,
    private markers: TaskMarkers,
  ) {}
  /** The check and the send share one place in the queue: an old snapshot must never offer
   * execution after the final ACK has allowed the host to forget its receipt. */
  async offer(owner: string, id: string, executorId: string, send: (task: TaskRecord) => void): Promise<void> {
    const previous = await this.bodies.current(owner, id)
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
      await this.bodies.store(task)
    }
    send(structuredClone(task))
  }
  /** Legacy hosts accept server-owned Tasks, but cannot deduplicate replays. */
  async offerLegacy(owner: string, id: string, send: (task: TaskRecord) => boolean): Promise<void> {
    const previous = await this.bodies.current(owner, id)
    if (!previous || previous.owner !== owner || !taskPending(previous) || previous.delivered) return
    // A legacy host cannot deduplicate a replay, so the command is recorded
    // as delivered before the send. The marker tells a restart that the
    // process stopped around the send, where only the host knows the outcome.
    await this.bodies.store({ ...previous, delivered: true, legacySending: true })
    const sent = send(structuredClone({ ...previous, delivered: true, legacySending: true }))
    await this.bodies.store({ ...previous, delivered: sent })
  }
  async settle(
    owner: string,
    id: string,
    result: unknown,
    denied?: string,
    executorId?: string,
    publish?: (task: TaskRecord) => void,
  ): Promise<TaskRecord | undefined> {
    const previous = await this.bodies.current(owner, id)
    if (!previous || previous.owner !== owner || (previous.delivery && previous.delivery.executorId !== executorId))
      return undefined
    if (taskPending(previous)) this.unpublished.add(id)
    if (!taskPending(previous) && !this.bodies.held(id)) {
      // Retry the durability boundary even when JSON was published by an
      // earlier attempt. An ACK can never precede this marker's sync.
      await this.markers.repair(previous)
    }
    const settled = await this.bodies.change(owner, id, (task) => {
      if (denied) {
        task.status = 'failed'
        task.error = { code: -32000, message: denied.slice(0, 1024) }
        task.input = {}
        return
      }
      task.result = taskResult(result, TASK_LIMITS.resultBytes)
      task.status = task.cancelRequested && task.result.cancelled === true ? 'cancelled' : 'completed'
      task.input = {}
    })
    if (settled && this.unpublished.has(id)) {
      publish?.(settled)
      this.unpublished.delete(id)
    }
    return settled
  }
  /** The client has the outcome: its record may be evicted when room is needed. */
  async issue(owner: string, id: string, releaseResult: boolean): Promise<void> {
    const previous = await this.bodies.current(owner, id)
    if (!previous || previous.owner !== owner || taskPending(previous)) return
    if (previous.resultIssuedAt && !releaseResult) return
    const task = releaseResult ? { ...previous } : await this.bodies.read(previous)
    task.resultIssuedAt ??= new Date(this.now()).toISOString()
    delete task.resultFetchedAt
    await this.bodies.store(task)
  }
  async acknowledgeOutcome(owner: string, id: string, executorId: string): Promise<boolean> {
    const previous = await this.bodies.current(owner, id)
    if (previous) {
      if (previous.owner !== owner || taskPending(previous) || previous.delivery?.executorId !== executorId)
        return false
      if (!previous.delivery.outcomeAcknowledged) {
        const task = await this.bodies.read(previous)
        task.delivery!.outcomeAcknowledged = true
        await this.bodies.store(task)
      }
    }
    // Also remove a proof left by a failed payload deletion. ENOENT makes a
    // repeated confirmation safe when the final receipt ACK itself was lost.
    const removed = await this.markers.removeReceipt(owner, id, executorId)
    // A fresh durable update already flushed the directory. A retry may
    // still owe a flush for a previous unlink, even if the proof is gone.
    if (removed || !previous || previous.delivery?.outcomeAcknowledged || this.bodies.held(id))
      await this.markers.syncDirectory()
    return true
  }
}
