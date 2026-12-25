// TabMcpCalls: the tool calls a server session asked this client to run, until
// each outcome is delivered. It owns the pending and recently seen calls, the
// session and task owner they belong to, their delivery (directly, through the
// durable executor, or through the results outbox) and what a session change
// does to them. The host runs the tools and shows the activity (McpCallsPort).
import { CALL_SESSION_ENDED } from '@kamin/bridge-contracts/call-end'
import { clientTool } from '@kamin/bridge-contracts/client-tools'
import type { McpCall, McpCallsPort, McpExecutor, McpOutcome } from './mcp-types.js'
import { receiveMcpFrame } from './mcp-frames.js'

/** How long a delivered call's id keeps a repeated offer from running again. */
export const RECENT_CALL_MS = 120_000
const RECENT_CALL_LIMIT = 4096

export class TabMcpCalls<C extends McpCall, O extends McpOutcome, D = string> {
  /** requestId → the call while it runs or awaits delivery. */
  readonly calls = new Map<string, C>()
  /** requestId → the permission question it waits on. */
  readonly permissions = new Map<string, (decision: D | 'cancelled' | 'disconnected') => void>()
  /** requestId → until when a repeated offer of it is ignored. */
  readonly recent = new Map<string, number>()
  /** The server session the calls belong to. */
  sessionId: string | null = null
  /** The task owner of this tab's session (durable calls outlive a socket). */
  owner: string | undefined
  private announcement: Promise<void> | undefined

  constructor(readonly port: McpCallsPort<C, O>) {}

  get executor(): McpExecutor<O> {
    return this.port.executor()
  }

  /** The `mcp:*` and `commands:request`/`commands:stop-shell` frames. True when
   *  the frame was consumed; a new `mcp:call` goes on to the host's handler. */
  receive(frame: { type: string }): boolean {
    return receiveMcpFrame(this, frame as { type: string; [field: string]: unknown })
  }

  /** Whether the transport of a step started now is still the one it started on. */
  bound(sessionId: string): { owner: string | undefined; sessionId: string; current(): boolean } {
    const owner = this.owner
    const socket = this.port.socket()
    return {
      owner,
      sessionId,
      current: () =>
        this.port.socket() === socket && this.sessionId === sessionId && this.owner === owner && this.port.authenticated(),
    }
  }

  /** A call id seen now; true when it was already running or delivered recently. */
  seen(requestId: string): boolean {
    const now = Date.now()
    for (const [id, expires] of this.recent) if (now >= expires) this.recent.delete(id)
    if (this.calls.has(requestId) || this.recent.has(requestId)) return true
    this.recent.set(requestId, now + RECENT_CALL_MS)
    if (this.recent.size > RECENT_CALL_LIMIT) this.recent.delete(this.recent.keys().next().value!)
    return false
  }

  /** Tell the server this tab's executor is ready and reconcile its journal. */
  announce(): void {
    if (this.port.hibernating() || this.announcement || !this.port.authenticated() || !this.sessionId || !this.owner) return
    const step = this.bound(this.sessionId)
    const sessionId = step.sessionId
    const socket = this.port.socket()
    this.announcement = Promise.resolve()
      .then(() => this.executor.id())
      .then(async (executorId) => {
        if (this.port.socket() !== socket || this.sessionId !== sessionId || !this.port.authenticated()) return
        this.port.send({ type: 'mcp:executor-ready', executorId })
        await this.executor.reconcile({
          ...step,
          send: (frame) => this.port.send(frame),
          deliver: (outcome) => this.port.results.deliver(sessionId, outcome),
        })
      })
      .catch((error) => {
        this.port.warn('[Bridge] MCP executor journal unavailable; heartbeat will retry', error)
        this.port.deliveryFailed()
      })
      .finally(() => {
        this.announcement = undefined
      })
  }

  /** Legacy clients can settle an outstanding question. Once approved, only
   *  the executor may report what actually happened, including during ack wait. */
  claimRendererReply(requestId: string): boolean {
    const call = this.calls.get(requestId)
    const resolve = this.permissions.get(requestId)
    if (!call || call.rendererSettled || call.executorId || call.taskOwner || call.preparation) return false
    if (call.controller && (!resolve || call.controller.signal.aborted)) return false
    call.rendererSettled = true
    resolve?.('cancelled')
    return this.calls.get(requestId) === call
  }

  /** Deliver an outcome and end its call; a failed delivery is reported. */
  async deliver(outcome: O): Promise<void> {
    const call = this.calls.get(outcome.requestId)
    if (!call) return
    try {
      outcome = await this.queue(outcome)
      if (this.calls.get(outcome.requestId) === call) this.port.activity(outcome.requestId, call, outcome)
    } catch (error) {
      if (this.calls.get(outcome.requestId) !== call) return
      this.port.deliveryFailed()
      this.port.activity(outcome.requestId, call, { status: 'failed', result: `Delivery failed: ${String(error)}` })
    } finally {
      if (this.calls.get(outcome.requestId) === call) {
        this.calls.delete(outcome.requestId)
        this.port.commandsChanged?.()
      }
    }
  }

  /** Hand an outcome to its transport: the socket (a resume's read), the
   *  executor's journal, or the results outbox of the current session. */
  async queue(outcome: O): Promise<O> {
    const call = this.calls.get(outcome.requestId)
    // Cold native resume reads attachments before a server session exists.
    // This request belongs to this socket, never to the task outbox.
    if (call?.preparation && call.toolName === 'Read' && !call.executorId) {
      if (!this.port.sendNow(outcome)) throw new Error('Workspace disconnected during resume')
      return outcome
    }
    outcome = { ...outcome, taskOwner: call?.taskOwner, executorId: call?.executorId }
    if (outcome.executorId) outcome = await this.executor.complete(outcome)
    if (outcome.executorId && (!this.sessionId || outcome.taskOwner !== this.owner)) return outcome
    if (!this.sessionId) throw new Error('MCP server session ended')
    return this.port.results.deliver(this.sessionId, outcome)
  }

  /** A server session that ended cannot acknowledge its pending calls. */
  abandon(requestId: string): void {
    const call = this.calls.get(requestId)
    if (!call) return
    call.controller?.abort(CALL_SESSION_ENDED)
    // Closed by the connection, not by the person: an automatic reason.
    this.permissions.get(requestId)?.('disconnected')
    // The executor must still save the actual outcome after its process exits.
    if (call.executorId) return
    this.calls.delete(requestId)
    this.port.commandsChanged?.()
    this.port.activity(requestId, call, { status: 'denied', result: 'MCP call cancelled: session ended' })
  }

  /** Cancel a call the server withdrew (only its own owner's). */
  cancel(requestId: string, taskOwner?: string): void {
    const call = this.calls.get(requestId)
    if (!call || call.taskOwner !== taskOwner) return
    call.controller?.abort()
    this.permissions.get(requestId)?.('cancelled')
  }

  /** End every open question of the running calls (a permission change, a disconnect). */
  withdrawAsks(reason: string, decision: 'cancelled' | 'disconnected'): void {
    for (const call of this.calls.values()) {
      call.finishPermissionHook?.(false, reason)
      call.finishTaskHook?.(false, reason)
    }
    for (const resolve of [...this.permissions.values()]) resolve(decision)
  }

  /** The session is confirmed: calls of a replaced session end, results flow to this one. */
  confirmed(sessionId: string): void {
    if (this.sessionId && this.sessionId !== sessionId) {
      for (const [id, call] of this.calls) if (!call.taskOwner || call.taskOwner !== this.owner) this.abandon(id)
      this.port.nextSession()
      this.recent.clear()
    }
    this.sessionId = sessionId
    this.port.results.attach(sessionId, this.owner)
    this.port.announce()
  }

  /** The session is not confirmed any more (a transport loss, a reconnect). The
   *  server keeps the session's calls while its client is away and does not
   *  offer them again (the reattach reports them), so a card the person has not
   *  answered stays open: its answer runs once and its outcome goes out through
   *  the results outbox when the session is back. Another session (confirmed)
   *  or the end of this one (detached) cancels it. A check that waits on the
   *  server's own answer (a permission or task hook) cannot get it over the
   *  lost socket and ends now. */
  lost(): void {
    this.port.results.detach()
    for (const call of this.calls.values()) {
      call.finishPermissionHook?.(false, 'Permission request disconnected')
      call.finishTaskHook?.(false, 'Permission request disconnected')
    }
  }

  /** After a reattach: `held` are the calls the server still waits on for this
   *  session. An open question of any other call cannot be answered any more
   *  (the server timed it out or ended it while the socket was away): it closes
   *  with the connection's reason. Task-owned calls reconcile through their journal. */
  reconcile(held: readonly string[]): void {
    const open = new Set(held)
    for (const [id, resolve] of [...this.permissions]) {
      const call = this.calls.get(id)
      if (!open.has(id) && !call?.taskOwner) resolve('disconnected')
    }
  }

  /** Another client took the session over. The server asks the person there what
   *  this one still asked, so these calls end here without an outcome; if the
   *  chat comes back, the server offers them anew. What runs already goes on. */
  taken(): void {
    for (const [id, call] of [...this.calls]) {
      const ask = this.permissions.get(id)
      if (call.executorId || (!ask && clientTool(call.toolName)?.timeoutMs !== null)) continue
      this.calls.delete(id)
      this.recent.delete(id)
      call.controller?.abort()
      ask?.('cancelled')
    }
    this.port.commandsChanged?.()
  }

  /** The socket went away (`terminal`: the session ended for good). */
  detached(terminal: boolean): void {
    this.port.results.detach()
    if (!terminal) return
    this.port.results.dispose()
    this.sessionId = null
    this.recent.clear()
    for (const id of this.calls.keys()) this.abandon(id)
  }
}
