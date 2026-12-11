// ============================================================================
// Types for Claude Max Proxy
// ============================================================================

export interface Config {
  port: number
  host: string
  debug: boolean
  verbose: boolean
}

export interface AccountInfo {
  email?: string
  organization?: string
  subscriptionType?: string
  apiKeySource?: string
}

export interface Stats {
  requests: number
  errors: number
  webSearches: number
  startedAt: Date
  lastRequestAt: Date | null
  lastResponse: string | null
}

export interface HealthCheck {
  sdk: boolean
  account: AccountInfo | null
  apiPing: number | null
  testResponse?: string
  error?: string
}

export interface ContentBlock {
  type: 'text' | 'image' | 'tool_use' | 'tool_result' | 'thinking' | 'redacted_thinking'
  text?: string
  source?: {
    type: 'base64'
    media_type: string
    data: string
  }
  // tool_use fields
  id?: string
  name?: string
  input?: Record<string, unknown>
  // tool_result fields
  tool_use_id?: string
  content?: string | ContentBlock[]
  is_error?: boolean
  // thinking fields
  thinking?: string
  // redacted_thinking fields
  data?: string
}
