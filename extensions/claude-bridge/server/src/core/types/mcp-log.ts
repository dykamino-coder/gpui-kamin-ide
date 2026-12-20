// One entry of a session's MCP request log (dashboard, test API).
export interface McpLogEntry {
  ts: number
  method: string
  status: 'ok' | 'error'
  error?: string
  durationMs?: number
  /** Where a forwarded tool call spent its time (mcp-trace). */
  phases?: import('../pty/mcp-trace').McpPhases
  /** The MCP revision the session's engine negotiated. */
  protocolVersion?: string
  /** On initialize: the revision the engine asked for. */
  requestedVersion?: string
}
