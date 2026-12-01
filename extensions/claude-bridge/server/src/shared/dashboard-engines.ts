/** Administrative inventory includes engines whose execution driver is still pending. */
export type DashboardEngineId = 'claude' | 'codex' | 'antigravity'

export interface EngineAdminCapabilities {
  login: 'terminal' | 'device-code' | 'pending'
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

export type EngineConsoleCommand = {
  label: string
  icon: string
  notice?: string
} & ({ launch: string } | { account: 'login' | 'logout' })

export interface EnginePresentation {
  /** Embedded licensed SVG paths in 0–24 coordinates. */
  icon: { paths: readonly string[] }
  console: { title: string; commands: EngineConsoleCommand[] }
}

export interface EngineCardDetails {
  models?: number
  defaultModel?: string
  quotas?: { label: string; remaining: number; limit: number; unit: string }[]
  usage?: { inputTokens: number; outputTokens: number }
  network?: { proxy: boolean; tlsVerify?: boolean }
}

export interface DashboardEngine extends EnginePresentation {
  id: DashboardEngineId
  displayName: string
  color: string
  loginCommand: string | null
  accountSource: 'dashboard-account' | null
  runnable: boolean
  enabled: boolean
  capabilities: EngineAdminCapabilities
  cli: EngineCliStatus
  account: { loggedIn: boolean | null; error: string | null }
  details?: EngineCardDetails
}
