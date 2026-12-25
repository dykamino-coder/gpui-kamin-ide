// The task executor a tab's durable calls run through (McpExecutor of TabMcpCalls).
import type { ExecutionClaim, McpExecutorJournal } from './mcp-journal.js'
import type { McpOutcome, McpTransport } from './mcp-types.js'

/** A durable mcp:call offer (the fields the executor reads). */
export interface TaskOffer {
  type?: string
  requestId: string
  taskOwner?: string
  executorId?: string
  cancelRequested?: boolean
  /** A lost run of a tool that only reads, offered again (ExecutionClaim 'lost'). */
  rerunLost?: boolean
}
/** mcp:task-status and mcp:receipt-ack name their owner; mcp:result-ack may not. */
type Frame = { type?: string; sessionId?: string; requestId: string; taskOwner: string; executorId?: string; cancelRequested?: boolean }
type Ack = { type?: string; sessionId?: string; requestId: string; taskOwner?: string; executorId?: string; accepted?: boolean }
type Transport = McpTransport<McpOutcome>
/** One profile-wide journal owns execution; connections only carry offers and
 * outcomes. Losing a tab/socket cannot grant another execution of the same ID. */
export class McpTaskExecutor {
  private delivering = new Map<string, Promise<unknown>>()
  constructor(private journal: McpExecutorJournal) {}
  id(): Promise<string> { return this.journal.id() }
  cancel(owner: string, id: string): void { this.journal.cancel(owner, id) }
  attachCancellation(owner: string, id: string, cancel: () => void): void { this.journal.attachCancellation(owner, id, cancel) }

  private deliver(outcome: McpOutcome, transport: Transport): void {
    const key = JSON.stringify([outcome.taskOwner, outcome.requestId])
    if (!transport.current() || this.delivering.has(key)) return
    const pending = transport.deliver(outcome).catch(error => {
      console.warn('[Bridge] MCP journal outcome delivery failed; announcement will retry', error)
    }).finally(() => { if (this.delivering.get(key) === pending) this.delivering.delete(key) })
    this.delivering.set(key, pending)
  }
  async reconcile(transport: Transport): Promise<void> {
    if (!transport.owner) return
    const executorId = await this.id()
    for (const entry of await this.journal.pending(transport.owner)) {
      if (!transport.current()) return
      if (entry.state === 'completed') this.deliver(entry.outcome!, transport)
      else transport.send({ type: 'mcp:receipt', sessionId: transport.sessionId,
        taskOwner: entry.owner, requestId: entry.requestId, executorId, state: 'acknowledged' })
    }
  }
  async offer<T extends TaskOffer>(msg: T, transport: Transport & { execute: (offer: T) => Promise<void> }): Promise<void> {
    if (!transport.current() || !msg.taskOwner || msg.taskOwner !== transport.owner || msg.executorId !== await this.id() || !transport.current()) return
    const claim = await this.journal.claim(msg.taskOwner, msg.requestId, msg.rerunLost === true)
    this.announce(msg, claim, transport)
    if (msg.cancelRequested) this.cancel(msg.taskOwner, msg.requestId)
    if (claim.state !== 'new') return
    // A claim committed across a disconnect is still owned here, but must not
    // start a side effect after its connection has already ended.
    try {
      await transport.execute({ ...msg, cancelRequested: msg.cancelRequested || !transport.current() })
    } catch (error) {
      this.journal.abandon(msg.taskOwner, msg.requestId)
      throw error
    }
  }
  async status(msg: Frame, transport: Transport): Promise<void> {
    if (!transport.current() || msg.taskOwner !== transport.owner || msg.executorId !== await this.id() || !transport.current()) return
    this.announce(msg, await this.journal.status(msg.taskOwner, msg.requestId), transport)
    if (msg.cancelRequested) this.cancel(msg.taskOwner, msg.requestId)
  }
  private announce(msg: { taskOwner?: string; requestId: string; executorId?: string }, claim: ExecutionClaim, transport: Transport): void {
    if (claim.state === 'completed') {
      this.deliver(claim.outcome, transport)
      return
    }
    if (transport.current()) {
      try { transport.send({ type: 'mcp:receipt', sessionId: transport.sessionId,
        taskOwner: msg.taskOwner!, requestId: msg.requestId, executorId: msg.executorId!,
        state: claim.state === 'indeterminate' || claim.state === 'lost' || claim.state === 'acknowledged' ? claim.state : 'running' }) }
      catch (error) { console.warn('[Bridge] MCP receipt delivery failed; next offer retries', error) }
    }
  }

  complete(outcome: McpOutcome): Promise<McpOutcome> {
    if (!outcome.executorId || !outcome.taskOwner) return Promise.resolve(outcome)
    return this.journal.complete(outcome.taskOwner, outcome)
  }
  async acknowledge(msg: Ack, owner: string | undefined): Promise<boolean> {
    if (msg.accepted && msg.taskOwner && msg.taskOwner === owner && msg.executorId === await this.id()) {
      await this.journal.acknowledge(msg.taskOwner, msg.requestId)
      return true
    }
    return false
  }
  async release(msg: Frame, owner: string | undefined): Promise<void> {
    if (msg.taskOwner === owner && msg.executorId === await this.id()) await this.journal.forget(msg.taskOwner, msg.requestId)
  }
}
