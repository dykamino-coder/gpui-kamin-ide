// ============================================================================
// Elicitation (MCP elicitation/create)
// ============================================================================

export interface PendingElicitation {
  /** Resolve the MCP HTTP response when user responds */
  resolve: (result: ElicitationResult) => void
  /** Reject on timeout/error */
  reject: (error: Error) => void
  /** Tool name this elicitation is for (e.g. AskUserQuestion, ExitPlanMode) */
  toolName: string
  /** The message/question shown to user */
  message: string
  /** JSON Schema for expected response */
  requestedSchema?: Record<string, unknown>
  /** A tool waits for the person's permission: its input, and whether the
   *  engine offers to allow it for the rest of the session. */
  permission?: ElicitationPermission
  createdAt: number
  /** JSON-RPC request id for response matching */
  jsonRpcId?: string | number
}

export interface ElicitationPermission {
  input: Record<string, unknown>
  always: boolean
}

export interface ElicitationResult {
  action: 'accept' | 'deny' | 'dismiss'
  content?: Record<string, unknown>
}
