import type { EncodedFrame } from '../transport/frames.js'
import type { ClientMessage } from './client-frames.js'
// The client tool calls (`mcp:call`) of a BridgeSession. Each request id runs
// the handler once: a redelivered call (a new socket, a server that did not
// hear the answer) never repeats the tool's effect while the call runs, while
// its outcome waits for the acknowledgement, and for RECENT_MS after that.
// Later, after the server session ended, or in a new process the id is new. The outcome is bound to the
// server session that asked and waits in the results outbox until that session
// acknowledges it (`mcp:result-ack`), re-sent after a reconnect of the same
// session and dropped with an ended one. `mcp:cancel` aborts the handler's signal.
import type { ServerFrame } from '../transport/frames.js'
import { McpResultOutbox, type McpOutcome } from './mcp-results.js'
import { CLIENT_INSTANCE, describe } from './util.js'

/** What a tool handler gets besides the call. */
export interface ToolCallContext {
  /** Aborted when the server withdraws the call or the session ends. */
  signal: AbortController['signal']
  /** The server session that asked; the outcome goes back to it only. */
  sessionId: string
}

/** One client tool call (`mcp:call`) as the handler gets it: the fields this
 *  SDK reads, typed, and any further field a newer server sends. */
export interface ToolCall {
  readonly type: 'mcp:call'
  readonly requestId: string
  readonly toolName: string
  /** The tool's arguments; `{}` when the server sent none. */
  readonly input: Readonly<Record<string, unknown>>
  /** Set for a task call: its outcome follows this owner to a new session. */
  readonly taskOwner?: string
  readonly [field: string]: unknown
}

export type ToolCallHandler = (call: ToolCall, context: ToolCallContext) => Promise<unknown>

/** The call in an admitted `mcp:call` frame (admission checked its requestId);
 *  null when it names no tool. */
export function readToolCall(frame: ServerFrame): ToolCall | null {
  if (typeof frame.toolName !== 'string' || !frame.toolName) return null
  const input = frame.input && typeof frame.input === 'object' && !Array.isArray(frame.input) ? (frame.input as Record<string, unknown>) : {}
  const { taskOwner, ...rest } = frame
  return {
    ...rest,
    type: 'mcp:call',
    requestId: frame.requestId as string,
    toolName: frame.toolName,
    input,
    ...(typeof taskOwner === 'string' && taskOwner ? { taskOwner } : {}),
  }
}

/** How long an acknowledged (or undeliverable) call's id keeps a repeated
 *  offer from running again. A pending outcome keeps it for as long as it waits. */
const RECENT_MS = 120_000
const RECENT_LIMIT = 4096

export class SessionToolCalls {
  private readonly running = new Map<string, AbortController>()
  private readonly recent = new Map<string, number>()
  private readonly outbox: McpResultOutbox
  private sessionId: string | null = null

  /** `sendRaw`: one serialized frame on the open session socket, false when it
   *  cannot go now; `send`: one protocol frame. */
  constructor(
    private readonly handler: ToolCallHandler | undefined,
    sendRaw: (frame: EncodedFrame) => boolean,
    private readonly send: (frame: ClientMessage) => boolean,
  ) {
    this.outbox = new McpResultOutbox((frame) => sendRaw(frame))
  }

  /** The `mcp:*` frames and the server's question for running calls; true when consumed. */
  receive(frame: ServerFrame): boolean {
    const requestId = frame.requestId as string
    switch (frame.type) {
      case 'mcp:call':
        this.call(frame, requestId)
        return true
      case 'mcp:cancel':
        this.running.get(requestId)?.abort()
        return true
      case 'mcp:result-ack': {
        const sessionId = typeof frame.sessionId === 'string' ? frame.sessionId : this.sessionId
        const ours = this.outbox.holds(requestId) || this.recent.has(requestId)
        if (sessionId) this.outbox.acknowledge(sessionId, requestId, frame.accepted !== false)
        // The window of a settled call starts at its acknowledgement.
        if (ours) this.remember(requestId)
        return true
      }
      case 'commands:request':
        // The server redelivers a call this client does not report as running.
        this.send({ type: 'commands:report', report: { calls: [...this.running.keys()].slice(0, 128).map((id) => ({ id, output: '' })), shells: [], instance: CLIENT_INSTANCE } })
        return true
    }
    return false
  }

  /** The session is confirmed: an outcome waiting for it goes out; another
   *  session's calls end (their outcomes can never be acknowledged). A task
   *  call's outcome follows its owner (`mcpTaskOwner`) to the new session. */
  confirmed(sessionId: string, taskOwner?: string): void {
    if (this.sessionId !== null && this.sessionId !== sessionId) {
      for (const controller of this.running.values()) controller.abort()
      this.running.clear()
      this.recent.clear()
    }
    this.sessionId = sessionId
    this.outbox.attach(sessionId, taskOwner)
  }

  /** The socket went away; outcomes wait for the same session to come back. */
  detached(): void {
    this.outbox.detach()
  }

  /** The session ended for good: running handlers are aborted, nothing more is sent. */
  dispose(): void {
    for (const controller of this.running.values()) controller.abort()
    this.running.clear()
    this.outbox.dispose()
    this.sessionId = null
  }

  private call(frame: ServerFrame, requestId: string): void {
    const sessionId = this.sessionId
    if (!sessionId || this.seen(requestId)) return
    const controller = new AbortController()
    this.running.set(requestId, controller)
    const owner = frame.taskOwner ? { taskOwner: frame.taskOwner as string } : {}
    const call = readToolCall(frame)
    void (async (): Promise<McpOutcome> => {
      try {
        if (!this.handler) throw new Error('This client executes no tools')
        if (!call) throw new Error('The tool call names no tool')
        const result = await this.handler(call, { signal: controller.signal, sessionId })
        return { type: 'mcp:response', requestId, ...owner, result }
      } catch (error) {
        return { type: 'mcp:denied', requestId, ...owner, reason: describe(error) }
      }
    })().then((outcome) => {
      if (this.running.get(requestId) !== controller) return // its session ended
      this.running.delete(requestId)
      this.remember(requestId)
      // Undelivered (session ended, capacity): the server withdraws the call itself.
      this.outbox.deliver(sessionId, outcome).catch(() => {})
    })
  }

  private remember(requestId: string): void {
    this.recent.delete(requestId)
    this.recent.set(requestId, Date.now() + RECENT_MS)
    if (this.recent.size > RECENT_LIMIT) this.recent.delete(this.recent.keys().next().value!)
  }

  /** True when `requestId` runs now, its outcome waits for the acknowledgement,
   *  or it was settled within RECENT_MS. */
  private seen(requestId: string): boolean {
    const now = Date.now()
    for (const [id, expires] of this.recent) if (now >= expires) this.recent.delete(id)
    return this.running.has(requestId) || this.outbox.holds(requestId) || this.recent.has(requestId)
  }
}
