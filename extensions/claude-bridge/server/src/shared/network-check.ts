import type { DashboardEngine } from '@kamin/bridge-contracts/dashboard-engines'

export type NetworkStage =
  'Configuration' | 'Proxy DNS' | 'Proxy TCP' | 'Proxy TLS' | 'Proxy CONNECT' | 'DNS' | 'TCP' | 'TLS' | 'HTTP'
export interface NetworkEndpoint {
  url: string
  purpose: string
  displayLabel?: string
  /** The anonymous reply has no reliable manufacturer-specific evidence. */
  genericResponse?: boolean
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
  /** An address typed by the admin: any HTTP response means reachable. */
  anyResponse?: boolean
}
export interface NetworkRoute {
  enabled: boolean
  address: string | null
  source: string
  applies: boolean
  tlsVerify: boolean
  chain?: string
  mixed?: boolean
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
  serviceConfirmed?: boolean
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

/** The last check of an address typed by the admin: one group, a row per route. */
export interface NetworkCustomSnapshot extends NetworkSnapshot {
  address: string | null
}

/** An admin-typed address as the URL the probe requests: host, host:port or an
 *  http/https URL; a bare host means https://host/. */
export function parseCustomAddress(input: string): { url: string } | { error: string } {
  const text = input.trim()
  if (!text) return { error: 'Enter a host, host:port or an http(s) URL.' }
  if (/\s/.test(text)) return { error: 'An address cannot contain spaces.' }
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text)?.[1]?.toLowerCase()
  if (scheme && scheme !== 'http' && scheme !== 'https')
    return { error: 'Only http and https addresses can be checked.' }
  if (!scheme && /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text))
    return { error: 'Only http and https addresses can be checked.' }
  let url: URL
  try {
    url = new URL(scheme ? text : `https://${text}`)
  } catch {
    return { error: 'This is not a valid address.' }
  }
  if (!url.hostname) return { error: 'This is not a valid address.' }
  if (url.username || url.password) return { error: 'Remove the user name and password from the address.' }
  url.hash = ''
  return { url: url.href }
}

export function networkErrorDetail(result: NetworkResult): string {
  return [result.stage, result.status !== null ? `HTTP ${result.status}` : null, result.code, result.error]
    .filter(Boolean)
    .join(' · ')
}

export function networkAddressLabel(row: NetworkEndpoint): string {
  const host = row.notice || new URL(row.url).host
  return row.displayLabel ? `${host} · ${row.displayLabel}` : host
}

export function networkProxyLabel(snapshot: Pick<NetworkSnapshot, 'id' | 'running' | 'currentProxy'>): string {
  if (snapshot.running) return 'Checking routes…'
  if (snapshot.id === null) return 'Not checked'
  const route = snapshot.currentProxy
  if (route.mixed) return `Mixed: direct and proxy ${route.address}`
  return route.applies ? `On ${route.address}` : 'Direct connection'
}

export function networkRowsByPriority(rows: readonly NetworkRow[]): NetworkRow[] {
  const priority = (row: NetworkRow) => (row.required ? 0 : 2) + (row.result?.reachable === false ? 0 : 1)
  return [...rows].sort((a, b) => priority(a) - priority(b))
}

/** One line per host; operations of the same host stay together in their first position. */
export function networkRowsByHost(rows: readonly NetworkRow[]): { host: string; rows: NetworkRow[] }[] {
  const hosts = new Map<string, NetworkRow[]>()
  for (const row of rows) {
    const host = row.notice || new URL(row.url).host
    const group = hosts.get(host)
    if (group) group.push(row)
    else hosts.set(host, [row])
  }
  return [...hosts].map(([host, group]) => ({ host, rows: group }))
}
