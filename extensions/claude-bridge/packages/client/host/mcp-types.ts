// The shapes TabMcpCalls keeps and the ports a host gives it. The host's own
// types (its pending call, outcome and permission decision) extend these.

/** One tool call the server asked this client to run. */
export interface McpCall {
  toolName: string
  input: Record<string, unknown>
  taskOwner?: string
  executorId?: string
  /** A read made while a resume prepares, before any server session exists. */
  preparation?: boolean
  /** A legacy renderer already answered it. */
  rendererSettled?: boolean
  controller?: { abort(): void; signal: { aborted: boolean } }
  output?: { last(): string }
  finishPermissionHook?: (ask: boolean, reason?: string) => void
  finishTaskHook?: (allowed: boolean, reason?: string) => void
}

/** The result of a call, sent back as `mcp:response` or `mcp:denied`. */
export type McpOutcome =
  | { type: 'mcp:response'; requestId: string; result: unknown; taskOwner?: string; executorId?: string | undefined }
  | { type: 'mcp:denied'; requestId: string; reason: string; taskOwner?: string; executorId?: string | undefined }

/** How a call ended, for the host's activity view. */
export type McpEnding<O> = O | { status: 'denied' | 'failed'; result: string }

/** The connection-bound transport a durable executor step runs against. */
export interface McpTransport<O> {
  owner: string | undefined
  sessionId: string
  /** Still the socket, session and owner the step started on. */
  current(): boolean
  send(frame: { type: string; [field: string]: unknown }): void
  deliver(outcome: O): Promise<O>
}

/** The durable task executor (a journal on disk in KaminIDE). */
export interface McpExecutor<O> {
  id(): Promise<string>
  reconcile(transport: McpTransport<O>): Promise<void>
  offer(frame: unknown, transport: McpTransport<O> & { execute(offer: unknown): Promise<void> }): Promise<void>
  status(frame: unknown, transport: McpTransport<O>): Promise<void>
  release(frame: unknown, owner: string | undefined): Promise<void>
  acknowledge(frame: unknown, owner: string | undefined): Promise<boolean>
  complete(outcome: O): Promise<O>
  cancel(owner: string, requestId: string): void
  attachCancellation(owner: string, requestId: string, cancel: () => void): void
}

/** The bounded outbox that retransmits results until the server acknowledges them. */
export interface McpResults<O> {
  attach(sessionId: string, owner: string | undefined): void
  detach(): void
  dispose(): void
  deliver(sessionId: string, outcome: O): Promise<O>
  acknowledge(sessionId: string, requestId: string, accepted: boolean): void
}

export interface McpCallsPort<C, O> {
  send(frame: { type: string; [field: string]: unknown }): void
  /** Sends a frame on the current socket now; false when it is not open. */
  sendNow(frame: O): boolean
  /** The current socket (compared by identity only). */
  socket(): unknown
  authenticated(): boolean
  hibernating(): boolean
  results: McpResults<O>
  /** The durable executor, created on first use. */
  executor(): McpExecutor<O>
  /** The executor if one was created (a cancel never creates it). */
  existingExecutor(): McpExecutor<O> | undefined
  /** Announce the executor (the host's entry; TabMcpCalls.announce does it). */
  announce(): void
  /** Runs a durable offer's call. */
  run(offer: unknown): Promise<void>
  /** A call ended: the host updates its activity view. */
  activity(requestId: string, call: C, ending: McpEnding<O>): void
  /** A result could not be delivered: the user must check the session. */
  deliveryFailed(): void
  /** A new server session took over: per-session tool state starts again. */
  nextSession(): void
  /** A pending command was removed. */
  commandsChanged?: () => void
  /** The tab's background shells, for `commands:request` and `commands:stop-shell`. */
  shells: {
    snapshot(owner: string | undefined): unknown
    stop(owner: string | undefined, id: string): void
  }
  warn(message: string, error: unknown): void
}
