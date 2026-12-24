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

export interface HealthCheck {
  sdk: boolean
  account: AccountInfo | null
  apiPing: number | null
  testResponse?: string
  error?: string
}
