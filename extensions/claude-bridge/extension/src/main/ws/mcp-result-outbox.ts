// Retain serialized MCP outcomes until the owning server session acknowledges
// settlement. Retry responses, never tools; bound memory and disconnected lifetime.
import { MCP_RESULT_LIMITS } from './mcp-result-limits'
import { mcpDiagnostic } from './mcp-diagnostics'
import type { ClientMessage } from '../../shared/mcp-protocol'

export { MCP_RESULT_LIMITS }
export type McpOutcome = Extract<ClientMessage, { type: 'mcp:response' | 'mcp:denied' }>
type Slot = { taskOwner?: string; sessionId: string; frame: string; bytes: number; lastSentAt?: number; expires: number; promise: Promise<McpOutcome>; resolve: (outcome: McpOutcome) => void; reject: (error: Error) => void }

// Keep the session field last so a task can follow its owner to a new
// session without decoding its immutable (possibly multi-megabyte) result.
function encode(outcome: McpOutcome, sessionId: string): string {
  const envelope = { ...outcome }
  delete envelope.sessionId
  envelope.sessionId = sessionId
  return JSON.stringify(envelope)
}

function rebind(slot: Slot, sessionId: string): string {
  const suffix = ',"sessionId":' + JSON.stringify(slot.sessionId) + '}'
  if (!slot.frame.endsWith(suffix)) return encode(JSON.parse(slot.frame), sessionId)
  return slot.frame.slice(0, -suffix.length) + ',"sessionId":' + JSON.stringify(sessionId) + '}'
}

export class McpResultOutbox {
  private blocked = false
  private drainTimer?: ReturnType<typeof setTimeout>
  private drainDelay = 20
  private retryScheduled = false
  private slots = new Map<string, Slot>()
  private bytes = 0
  private sessionId: string | null = null
  private taskOwner: string | undefined
  private timer: ReturnType<typeof setInterval> | null = null
  constructor(private sendFrame: (frame: string, bytes: number) => boolean) {}

  deliver(sessionId: string, outcome: McpOutcome): Promise<McpOutcome> {
    const existing = this.slots.get(outcome.requestId)
    if (existing) return existing.taskOwner === outcome.taskOwner && (existing.sessionId === sessionId || !!outcome.taskOwner) ? existing.promise : Promise.reject(new Error('MCP result session mismatch'))
    if (outcome.taskOwner && this.sessionId && outcome.taskOwner !== this.taskOwner) return Promise.reject(new Error('MCP result task owner mismatch'))
    if (outcome.taskOwner && outcome.taskOwner === this.taskOwner && this.sessionId) sessionId = this.sessionId
    if (this.slots.size >= MCP_RESULT_LIMITS.count) return Promise.reject(new Error('MCP result delivery count capacity exceeded'))
    let frame: string
    // Reserve room for one compact failure per slot even when payload storage
    // is saturated. A finished tool must still answer its server request.
    const payloadBudget = MCP_RESULT_LIMITS.bytes - MCP_RESULT_LIMITS.count * 1024
    const failure = (reason: string): McpOutcome => ({
      type: 'mcp:response', requestId: outcome.requestId, taskOwner: outcome.taskOwner,
      result: { isError: true, content: [{ type: 'text', text: `Error: ${reason}. The tool may already have completed; inspect its effects before retrying. For reads, request a smaller range or narrower query.` }] },
    })
    try { frame = encode(outcome, sessionId) } catch (error) {
      if (outcome.executorId) return Promise.reject(error)
      outcome = failure('Tool result cannot be serialized')
      frame = encode(outcome, sessionId)
    }
    let bytes = Buffer.byteLength(frame)
    if (bytes > MCP_RESULT_LIMITS.frameBytes || this.bytes + bytes > payloadBudget) {
      if (outcome.executorId) return Promise.reject(new Error('Durable MCP result awaits transport capacity'))
      outcome = failure('Tool result exceeds the bounded delivery byte budget')
      frame = encode(outcome, sessionId)
      bytes = Buffer.byteLength(frame)
    }
    if (bytes > MCP_RESULT_LIMITS.frameBytes || this.bytes + bytes > MCP_RESULT_LIMITS.bytes) {
      return Promise.reject(new Error('MCP result delivery capacity exceeded'))
    }
    let resolve!: (outcome: McpOutcome) => void
    let reject!: (error: Error) => void
    const promise = new Promise<McpOutcome>((ok, fail) => { resolve = ok; reject = fail })
    const slot: Slot = {
      taskOwner: outcome.taskOwner, sessionId, frame, bytes, promise, resolve, reject,
      expires: Date.now() + (outcome.taskOwner ? 86_400_000 : MCP_RESULT_LIMITS.lifetimeMs),
    }
    this.slots.set(outcome.requestId, slot)
    this.bytes += bytes
    mcpDiagnostic('result-queued', { requestId: outcome.requestId, sessionId, bytes, queuedBytes: this.bytes, queuedCount: this.slots.size })
    this.timer ??= setInterval(() => this.flush(), MCP_RESULT_LIMITS.retryMs)
    this.timer.unref?.()
    this.trySend(outcome.requestId, slot)
    return promise
  }

  attach(sessionId: string, taskOwner?: string): void {
    this.taskOwner = taskOwner
    this.sessionId = sessionId
    mcpDiagnostic('transport-attached', { sessionId, queuedCount: this.slots.size, queuedBytes: this.bytes })
    for (const [id, slot] of this.slots) {
      if (slot.taskOwner && slot.taskOwner === taskOwner) {
        if (slot.sessionId === sessionId) {
          slot.lastSentAt = undefined
          continue
        }
        const frame = rebind(slot, sessionId)
        const bytes = Buffer.byteLength(frame)
        if (bytes > MCP_RESULT_LIMITS.frameBytes || this.bytes - slot.bytes + bytes > MCP_RESULT_LIMITS.bytes) {
          this.finish(id, new Error('MCP result reattach capacity exceeded'))
          continue
        }
        this.bytes += bytes - slot.bytes
        Object.assign(slot, { sessionId, frame, bytes, lastSentAt: undefined })
      } else if (slot.taskOwner || slot.sessionId !== sessionId) this.finish(id, new Error('MCP result belongs to an ended server session'))
      else slot.lastSentAt = undefined
    }
    this.flush()
  }

  detach(): void {
    this.clearDrain()
    mcpDiagnostic('transport-detached', { sessionId: this.sessionId ?? undefined, queuedCount: this.slots.size, queuedBytes: this.bytes })
    this.sessionId = null
  }

  acknowledge(sessionId: string, requestId: string, accepted: boolean): void {
    const slot = this.slots.get(requestId)
    if (!slot || sessionId !== this.sessionId || sessionId !== slot.sessionId) return
    this.finish(requestId, accepted ? undefined : new Error('Server no longer accepts this MCP result'))
    // An ack means the socket has drained at least one frame. Coalesce
    // synchronous acknowledgements and leave the retry timer as a fallback.
    if (!this.blocked || this.retryScheduled || !this.slots.size) return
    this.retryScheduled = true
    queueMicrotask(() => {
      this.retryScheduled = false
      if (this.blocked) this.flush()
    })
  }

  dispose(): void {
    this.detach()
    for (const id of this.slots.keys()) this.finish(id, new Error('MCP result delivery cancelled: session ended'))
  }

  private flush(): void {
    this.blocked = false
    for (const [id, slot] of this.slots) this.trySend(id, slot)
    if (!this.blocked) this.clearDrain()
  }

  // A full socket can have no outstanding MCP ack to wake us. Probe once
  // per queue at 20, 80, 260 and 800 ms, then rely on the normal retry.
  private waitForDrain(): void {
    this.blocked = true
    if (this.drainTimer || this.drainDelay >= MCP_RESULT_LIMITS.retryMs || !this.sessionId || !this.slots.size) return
    this.drainTimer = setTimeout(() => {
      this.drainTimer = undefined
      this.drainDelay *= 3
      if (this.blocked) this.flush()
    }, this.drainDelay)
    this.drainTimer.unref?.()
  }

  private clearDrain(): void {
    if (this.drainTimer) clearTimeout(this.drainTimer)
    this.drainTimer = undefined
    this.drainDelay = 20
    this.blocked = false
  }

  private trySend(id: string, slot: Slot): void {
    const now = Date.now()
    if (now >= slot.expires) return this.finish(id, new Error('MCP result acknowledgement timed out'))
    if (this.sessionId !== slot.sessionId || (slot.taskOwner !== undefined && slot.taskOwner !== this.taskOwner)) return
    if (slot.lastSentAt !== undefined && now - slot.lastSentAt < MCP_RESULT_LIMITS.retryMs) return
    try {
      const enqueued = this.sendFrame(slot.frame, slot.bytes)
      mcpDiagnostic(enqueued ? 'result-enqueued' : 'result-backpressured', { requestId: id, sessionId: slot.sessionId, bytes: slot.bytes })
      if (enqueued) slot.lastSentAt = now
      else this.waitForDrain()
    } catch { this.waitForDrain() }
  }

  private finish(id: string, error?: Error): void {
    const slot = this.slots.get(id)
    if (!slot) return
    mcpDiagnostic(error ? 'result-delivery-failed' : 'result-acknowledged', { requestId: id, sessionId: slot.sessionId })
    this.slots.delete(id)
    this.bytes -= slot.bytes
    if (!this.slots.size) {
      this.clearDrain()
      if (this.timer) clearInterval(this.timer)
      this.timer = null
    }
    if (error) slot.reject(error)
    else slot.resolve(JSON.parse(slot.frame) as McpOutcome)
  }
}
