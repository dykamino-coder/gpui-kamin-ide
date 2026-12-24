// ============================================================================
// MCP tool call flow (server ↔ client host)
// ============================================================================

// ---------------------------------------------------------------------------
// MCP pending call tracking
// ---------------------------------------------------------------------------

import type { InvokeDeadline } from '@kamin/bridge-contracts/invoke-policy'

export interface PendingMcpCall {
  taskCompletionHook?: boolean
  taskCreationHook?: boolean
  resolve: (result: unknown) => void
  reject: (error: Error) => void
  /** Machine time left for the call; null for a tool that itself waits for the person. */
  deadline: InvokeDeadline | null
  retryWait?: () => void
  onProgress?: (step: number) => void
  toolName: string
  createdAt: number
  /** Session that owns this call — lets the reaper skip sessions with
   *  inflight work, and lets graceful shutdown reject only the relevant
   *  calls. Required since 6.2.58. */
  sessionId: string
  /** Original tool input — kept so an undelivered call can be re-sent when
   *  the client reattaches after a WS drop. */
  input: Record<string, unknown>
  /** Whether the mcp:call frame actually went out on an OPEN socket. Calls
   *  issued while the session was detached are re-sent on reattach; calls
   *  that were delivered are NOT (the surviving client may still be
   *  executing them — re-sending would double side effects). */
  delivered: boolean
  /** Client socket that accepted the frame. A call delivered to an earlier
   *  socket is redelivered when the currently bound client reports that it
   *  does not hold it (INC-2026-0093). */
  deliveredTo?: unknown
  /** The client's last word: the call's permission card was open, so it had not started. */
  asked?: boolean
  /** When that card was first reported open (ms). */
  askedAt?: number
  /** A read-only call lost with its client process was already sent once to the next one. */
  rerunLost?: boolean
}
