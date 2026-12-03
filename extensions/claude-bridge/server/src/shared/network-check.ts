import type { DashboardEngine } from './dashboard-engines'

export type NetworkStage =
  'Configuration' | 'Proxy DNS' | 'Proxy TCP' | 'Proxy TLS' | 'Proxy CONNECT' | 'DNS' | 'TCP' | 'TLS' | 'HTTP'
export interface NetworkEndpoint {
  url: string
  purpose: string
  required: boolean
  actor: 'server' | 'admin-browser'
  method: 'GET' | 'POST'
  expectedStatuses: readonly number[]
  /** All checks must match in addition to the status. Paths address JSON or header.<name>. */
  responseChecks?: readonly { path: string; value: string | number; contains?: boolean }[]
  headers?: Readonly<Record<string, string>>
  /** A credential-free request body, never derived from account state. */
  body?: string
  notice?: string
}
export interface NetworkRoute {
  enabled: boolean
  address: string | null
  source: string
  applies: boolean
  tlsVerify: boolean
  chain?: string
}
export interface NetworkCertificate {
  subject: string
  issuer: string
  validFrom: string
  validTo: string
  fingerprint: string
  authorized: boolean
  error: string | null
}
export interface NetworkResult {
  reachable: boolean
  stage: NetworkStage
  code: string | null
  error: string | null
  status: number | null
  elapsedMs: number
  checkedAt: string
  dns: string
  tcp: boolean
  tls: boolean | null
  certificate: NetworkCertificate | null
}
export interface NetworkRow extends NetworkEndpoint {
  id: string
  route: NetworkRoute
  state: 'idle' | 'queued' | 'running' | 'done'
  result: NetworkResult | null
}
export interface NetworkGroup {
  id: string
  name: string
  icon: DashboardEngine['icon'] | null
  route: NetworkRoute
  rows: NetworkRow[]
}
export interface NetworkSnapshot {
  id: string | null
  running: boolean
  startedAt: string | null
  finishedAt: string | null
  groups: NetworkGroup[]
  currentProxy: NetworkRoute
}

export function networkErrorDetail(result: NetworkResult): string {
  return [result.stage, result.code, result.error].filter(Boolean).join(' · ')
}

export function networkRowsByPriority(rows: readonly NetworkRow[]): NetworkRow[] {
  const priority = (row: NetworkRow) => (row.required ? 0 : 2) + (row.result?.reachable === false ? 0 : 1)
  return [...rows].sort((a, b) => priority(a) - priority(b))
}
