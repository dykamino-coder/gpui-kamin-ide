export interface UserTimeSeriesEntry {
  userName: string
  engine?: 'claude' | 'codex'
  period: string
  requests: number
  inputTokens: number
  outputTokens: number
}
export interface HealthCheck {
  sessions: number
  account: { email?: string; organization?: string; subscriptionType?: string } | null
  apiPing: number | null
  testResponse?: string
  error?: string
  model?: string
}
export interface ServerConfig {
  port: number
  host: string
  httpProxy: string | null
  httpsProxy: string | null
  caCert: string | null
  logLevel: string
  maxRequests: number
}
export interface BridgeEvent {
  type: string
  data: unknown
  timestamp: number
}
export interface InitData {
  stats: { startedAt: string }
  health?: HealthCheck | null
}
