/** Administrative inventory includes engines whose execution driver is still pending. */
export type DashboardEngineId = 'claude' | 'codex' | 'antigravity'

export interface EngineAdminCapabilities {
  login: 'claude-terminal' | 'codex-device' | 'pending'
  models: 'history' | 'catalog' | 'pending'
  quotas: 'available' | 'pending'
  usage: 'available' | 'pending'
  settings: 'shared' | 'pending'
  cliUpdate: false
  hooks: false
  plugins: false
  permissions: false
}

export interface EngineCliStatus {
  available: boolean
  version: string | null
  reason: string | null
}

export interface DashboardEngine {
  id: DashboardEngineId
  displayName: string
  runnable: boolean
  enabled: boolean
  capabilities: EngineAdminCapabilities
  cli: EngineCliStatus
  account: { loggedIn: boolean | null; error: string | null }
}
