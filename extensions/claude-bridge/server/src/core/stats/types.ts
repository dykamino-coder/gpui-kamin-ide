// ============================================================================
// Stats Types — shared interfaces for the stats module
// ============================================================================

// ---------------------------------------------------------------------------
// Request log entry — represents a single proxied request
// ---------------------------------------------------------------------------

export interface RequestLogEntry {
  id: string
  timestamp: Date
  endpoint: 'anthropic' | 'openai' | 'pty'
  method: string
  model: string
  pluginId: string
  userName?: string
  durationMs: number
  inputTokens: number
  outputTokens: number
  /** Tokens read from prompt cache (Anthropic cache_read_input_tokens) */
  cacheReadTokens: number
  /** Tokens written to prompt cache (Anthropic cache_creation_input_tokens) */
  cacheWriteTokens: number
  toolsUsed: string[]
  status: 'success' | 'error' | 'streaming' | 'cancelled'
  statusCode: number
  error?: string
  /** Full request body (messages, system, tools) — only for captured requests */
  requestBody?: unknown
  /** Full response text */
  responseText?: string
  /** true = real user message, false = tool follow-up from agent */
  isUserRequest?: boolean
  /** Extracted user message text (only for isUserRequest=true) */
  userMessage?: string
  /** Session key linking this request to a reusable SDK session */
  sessionKey?: string
  /** Client task/session ID from request headers (X-Roo-Task-ID, etc.) */
  clientTaskId?: string
  /** Raw request headers (JSON) for future analysis */
  rawHeaders?: Record<string, string>
}
