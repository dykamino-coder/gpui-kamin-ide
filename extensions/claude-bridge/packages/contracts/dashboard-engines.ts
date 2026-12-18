import type { EngineAccountSnapshot } from './engine-account-snapshot.js'

/** Administrative inventory includes engines whose execution driver is still pending. */
import type { DashboardEngineId } from '@kamin/bridge-client/session/engine-description'
export type { DashboardEngineId } from '@kamin/bridge-client/session/engine-description'
export const ENGINE_OBSERVATION_GROUPS = [
  'auth',
  'quotas',
  'settings',
  'statistics',
  'models',
  'defaultModel',
  'cli',
  'network',
] as const
export type EngineObservationGroup = (typeof ENGINE_OBSERVATION_GROUPS)[number]
export type EngineAccountIdentity = Pick<EngineAccountSnapshot, 'email' | 'plan' | 'tokenExpiresAt' | 'signInExpiresAt'>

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
  warning?: string
  observedAt?: string
  available: boolean
  version: string | null
  reason: string | null
}

export type EngineConsoleCommand = {
  label: string
  icon: string
  notice?: string
} & ({ launch: string } | { account: 'login' | 'logout' })

/** The console's plain shell: no engine command, the console's environment.
 *  Launched on /ws/terminal with `engine` empty and `command` = `launch`. */
export const CONSOLE_SHELL = { label: 'Shell', icon: 'fa-solid fa-terminal', launch: 'shell' } as const

export interface EnginePresentation {
  /** Embedded licensed SVG paths in 0–24 coordinates. */
  icon: { paths: readonly string[] }
  console: { title: string; commands: EngineConsoleCommand[] }
}

export interface EngineCardDetails {
  /** Source groups. accountSnapshot below is a projection for presentation only. */
  authSnapshot?: EngineAccountIdentity
  quotaSnapshot?: EngineAccountSnapshot
  observedAt?: Partial<Record<EngineObservationGroup, string>>
  accountSnapshot?: EngineAccountSnapshot
  models?: number
  defaultModel?: string
  /** `description`: what the bucket counts, when the label is the CLI's own key. */
  quotas?: { label: string; description?: string; remaining: number; limit: number; unit: string }[]
  /** When the engine last reported the quotas (ISO time); absent: read live. */
  quotasAt?: string
  usage?: { inputTokens: number; outputTokens: number }
  statisticsError?: string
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
