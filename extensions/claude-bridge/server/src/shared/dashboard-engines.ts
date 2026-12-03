import type { EngineAccountSnapshot } from './engine-account-snapshot'

/** Administrative inventory includes engines whose execution driver is still pending. */
export type DashboardEngineId = 'claude' | 'codex' | 'antigravity'
export type EngineObservationGroup = 'auth' | 'quotas' | 'settings' | 'statistics'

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
  accountSnapshot?: EngineAccountSnapshot
  models?: number
  defaultModel?: string
  /** `description`: what the bucket counts, when the label is the CLI's own key. */
  quotas?: { label: string; description?: string; remaining: number; limit: number; unit: string }[]
  /** When the engine last reported the quotas (ISO time); absent: read live. */
  quotasAt?: string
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
  /** Source observation times, retained when a response comes from a cache. */
  observedAt?: Partial<Record<EngineObservationGroup, string>>
  details?: EngineCardDetails
}
