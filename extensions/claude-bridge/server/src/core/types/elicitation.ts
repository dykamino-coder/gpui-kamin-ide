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
  /** A connector asks, not the model: its name, and the question without it. */
  connector?: ConnectorQuestion
  createdAt: number
  /** JSON-RPC request id for response matching */
  jsonRpcId?: string | number
}

export interface ConnectorQuestion {
  name?: string
  message: string
}

export interface ElicitationPermission {
  input: Record<string, unknown>
  always: boolean
  /** Why it is asked, in the words of the hook that asks. */
  reason?: string
}

export interface ElicitationResult {
  action: 'accept' | 'deny' | 'dismiss'
  content?: Record<string, unknown>
}

/** An MCP server's `elicitation/create`, as the engine's adapter received it. */
export interface McpElicitation {
  /** The MCP server's name: what the hooks' matcher is compared with. */
  serverName: string
  mode: 'form' | 'url'
  message: string
  url?: string
  requestedSchema?: Record<string, unknown>
  elicitationId?: string
  /** Who asks, named on the chat's card when the adapter knows it. */
  from?: string
}

/** The MCP answer to it: the person's, or a hook's. */
export interface McpElicitationAnswer {
  action: 'accept' | 'decline' | 'cancel'
  content?: Record<string, unknown>
}
