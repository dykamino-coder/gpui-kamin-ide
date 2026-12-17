import type { RequestLogEntry, ServerConfig, ExtendedStats, UserTimeSeriesEntry } from '../types'
import { getSessionToken, isAuthenticated } from '../signals/auth'
import type { PlanUsageData as UsageData } from '../../../shared/plan-usage'
import type { McpUsageReport } from '@kamin/bridge-contracts/mcp-report'
import type { DashboardEngine, DashboardEngineId } from '@kamin/bridge-contracts/dashboard-engines'
import type { EngineAccountError, EngineAccountStatus, EngineDeviceLogin } from '@kamin/bridge-contracts/engine-account'
import type { NetworkSnapshot } from '../../../shared/network-check'
import type { SessionRow } from './ws-client'
import {
  toCodexError,
  type CodexAccountStatus,
  type CodexDeviceLogin,
  type CodexErrorInfo,
} from '../components/dashboard/codex-account-model'

function authHeaders(): Record<string, string> {
  const token = getSessionToken()
  return token ? { Authorization: `Bearer ${token}` } : {}
}

/** Handle 401 responses — clear auth state */
function handle401(res: Response): void {
  if (res.status === 401) {
    isAuthenticated.value = false
    localStorage.removeItem('dashboard_session_token')
  }
}

async function fetchJson<T>(path: string): Promise<T> {
  const res = await fetch(path, { headers: authHeaders() })
  handle401(res)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

async function postJson<T>(path: string): Promise<T> {
  const res = await fetch(path, { method: 'POST', headers: authHeaders() })
  handle401(res)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

/** Carries the selected account driver's plain-language error. */
export class EngineAccountApiError extends Error {
  constructor(public readonly info: EngineAccountError) {
    super(info.message)
  }
}

async function accountPost<T>(path: string): Promise<T> {
  const res = await fetch(path, { method: 'POST', headers: authHeaders() })
  handle401(res)
  if (!res.ok) {
    const body = await res.json().catch(() => null)
    throw new EngineAccountApiError(toCodexError(body, `HTTP ${res.status}`))
  }
  return res.json()
}

async function deleteJson<T>(path: string): Promise<T> {
  const res = await fetch(path, { method: 'DELETE', headers: authHeaders() })
  handle401(res)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

export const api = {
  getNetworkCheck: () => fetchJson<NetworkSnapshot>('/api/dashboard/network-check'),
  startNetworkCheck: () => postJson<NetworkSnapshot>('/api/dashboard/network-check'),
  getEngineAccount: (id: string, force = false) =>
    fetchJson<EngineAccountStatus>(
      `/api/engines/${encodeURIComponent(id)}/account/status${force ? '?force=true' : ''}`,
    ),
  getEngineLimits: (id: string, force = false) =>
    fetchJson<{ limits: EngineRateLimits | null }>(
      `/api/engines/${encodeURIComponent(id)}/account/limits${force ? '?force=true' : ''}`,
    ),
  startEngineLogin: (id: string) =>
    accountPost<EngineDeviceLogin>(`/api/engines/${encodeURIComponent(id)}/account/login`),
  cancelEngineLogin: (id: string) => accountPost<{ ok: true }>(`/api/engines/${encodeURIComponent(id)}/account/cancel`),
  logoutEngine: (id: string) => accountPost<{ ok: true }>(`/api/engines/${encodeURIComponent(id)}/account/logout`),
  getEngines: (force = false, engine?: string) => {
    const now = new Date()
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
    const query = new URLSearchParams({ todayStart: start.toISOString(), todayEnd: end.toISOString() })
    if (force) query.set('force', 'true')
    if (engine) query.set('engine', engine)
    return fetchJson<{ engines: DashboardEngine[] }>(`/api/dashboard/engines?${query}`)
  },
  setEngineEnabled: async (id: DashboardEngineId, enabled: boolean) => {
    const res = await fetch(`/api/dashboard/engines/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    })
    handle401(res)
    if (!res.ok) {
      const body = await res.json().catch(() => null)
      throw new Error(typeof body?.error === 'string' ? body.error : `Could not save engine state (HTTP ${res.status})`)
    }
    return res.json() as Promise<{ id: DashboardEngineId; enabled: boolean; observedAt: string }>
  },
  getMcpReport: () => fetchJson<McpUsageReport>('/api/dashboard/mcp-report'),
  getSessions: () =>
    fetchJson<{
      sessions: Array<SessionRow & { durationSec: number; idleSec: number }>
      /** Dashboard event seq the list reflects; absent from older servers. */
      revision?: number
    }>('/api/dashboard/sessions'),
  killSession: (id: string) =>
    postJson<{ ok: boolean; id: string }>(`/api/dashboard/sessions/${encodeURIComponent(id)}/kill`),
  getStatus: () => fetchJson<Record<string, unknown>>('/api/dashboard/status'),
  getStats: () => fetchJson<ExtendedStats>('/api/dashboard/stats'),
  getRequests: (limit = 50, offset = 0) =>
    fetchJson<RequestLogEntry[]>(`/api/dashboard/requests?limit=${limit}&offset=${offset}`),
  getFilteredRequests: (filter: { endpoint?: string; userName?: string; status?: string }, limit = 50, offset = 0) => {
    const params = new URLSearchParams()
    params.set('limit', String(limit))
    params.set('offset', String(offset))
    if (filter.endpoint) params.set('endpoint', filter.endpoint)
    if (filter.userName) params.set('userName', filter.userName)
    if (filter.status) params.set('status', filter.status)
    return fetchJson<RequestLogEntry[]>(`/api/dashboard/requests?${params.toString()}`)
  },
  getUserChat: (userName: string) =>
    fetchJson<RequestLogEntry[]>(`/api/dashboard/user-chat/${encodeURIComponent(userName)}`),
  getRequest: (id: string) => fetchJson<RequestLogEntry>(`/api/dashboard/requests/${id}`),
  getConfig: () => fetchJson<ServerConfig>('/api/dashboard/config'),
  refreshHealth: (prompt?: string, force = false) => {
    const params = new URLSearchParams()
    if (prompt) params.set('prompt', prompt)
    if (force) params.set('force', 'true')
    const qs = params.toString()
    return postJson<Record<string, unknown>>(`/api/dashboard/health/refresh${qs ? `?${qs}` : ''}`)
  },
  getAccount: (force = false) => fetchJson<AccountInfo>(`/api/dashboard/account${force ? '?force=true' : ''}`),
  getUsage: (force = false) => fetchJson<UsageData>(`/api/dashboard/usage${force ? '?force=1' : ''}`),
  getAuthStatus: (force = false) =>
    fetchJson<{ loggedIn: boolean; authMethod?: string; apiProvider?: string; error?: string }>(
      `/api/dashboard/auth-status${force ? '?force=true' : ''}`,
    ),
  // Shared ChatGPT (codex) account of this Bridge server.
  getCodexLimits: (force = false) =>
    fetchJson<{ limits: EngineRateLimits | null }>(`/api/dashboard/codex/limits${force ? '?force=true' : ''}`),
  getCodexAccount: (force = false) =>
    fetchJson<CodexAccountStatus>(`/api/dashboard/codex/account${force ? '?force=true' : ''}`),
  startCodexLogin: () => accountPost<CodexDeviceLogin>('/api/dashboard/codex/login'),
  cancelCodexLogin: () => accountPost<{ ok: true }>('/api/dashboard/codex/login/cancel'),
  logoutCodex: () => accountPost<{ ok: true }>('/api/dashboard/codex/logout'),
  clearHistory: () => deleteJson<{ ok: boolean }>('/api/dashboard/requests'),
  deleteByFilter: (filter: { endpoint?: string; userName?: string; status?: string }) => {
    const params = new URLSearchParams()
    if (filter.endpoint) params.set('endpoint', filter.endpoint)
    if (filter.userName) params.set('userName', filter.userName)
    if (filter.status) params.set('status', filter.status)
    return deleteJson<{ ok: boolean; deleted: number }>(`/api/dashboard/requests/filter?${params.toString()}`)
  },
  getUserTimeSeries: (period: string = 'day', days: number = 30) =>
    fetchJson<UserTimeSeriesEntry[]>(`/api/dashboard/stats/timeseries?period=${period}&days=${days}`),
  getUsers: (engine: string = 'all') =>
    fetchJson<UserSummary[]>(`/api/dashboard/users${engine === 'all' ? '' : `?engine=${engine}`}`),
  getUsersWithBuild: async (engine: string = 'all'): Promise<{ list: UserSummary[]; building: number | null }> => {
    const res = await fetch(`/api/dashboard/users${engine === 'all' ? '' : `?engine=${engine}`}`, {
      headers: authHeaders(),
    })
    handle401(res)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const pct = res.headers.get('X-Stats-Building')
    return { list: (await res.json()) as UserSummary[], building: pct == null ? null : Number(pct) }
  },
  getCosts: (days: number, engine: string = 'all') =>
    fetchJson<CostSeries>(
      `/api/dashboard/costs?days=${days}&timezone=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}${engine === 'all' ? '' : `&engine=${engine}`}`,
    ),
  getUserRequests: (userName: string, limit = 50) =>
    fetchJson<RequestLogEntry[]>(`/api/dashboard/users/${encodeURIComponent(userName)}/requests?limit=${limit}`),

  // Proxy settings
  getProxySettings: () => fetchJson<ProxySettings>('/api/dashboard/proxy-settings'),
  updateProxySettings: async (settings: Partial<ProxySettings>) => {
    const res = await fetch('/api/dashboard/proxy-settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(settings),
    })
    handle401(res)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return res.json() as Promise<ProxySettings>
  },
  resetProxySettings: () => deleteJson<ProxySettings>('/api/dashboard/proxy-settings'),
  updateToken: async (id: string, patch: { name?: string }) => {
    const res = await fetch(`/api/dashboard/tokens/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(patch),
    })
    handle401(res)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return res.json()
  },
  uploadCaCert: async (file: File) => {
    const formData = new FormData()
    formData.append('cert', file)
    const res = await fetch('/api/dashboard/proxy-settings/cert', {
      method: 'POST',
      headers: authHeaders(),
      body: formData,
    })
    handle401(res)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return res.json() as Promise<ProxySettings & { path: string }>
  },
}

export interface ProxySettings {
  httpProxy: string | null
  httpsProxy: string | null
  noProxy: string | null
  caCert: string | null
  logLevel: string
  maxRequests: number
  [key: string]: unknown
}

export interface AccountInfo {
  email: string | null
  plan: string | null
  organization?: string | null
  apiKeySource?: string | null
  expiresAt?: number | null
  /** End of the stored claude.ai sign-in (ISO), from `claude auth status`. */
  loginExpiresAt?: string | null
  displayName?: string | null
  error?: string
}

export interface UserEngineSummary {
  sessions: number
  totalInputs: number
  responses: number
  tokens: { input: number; output: number; cacheRead: number; cacheCreation: number }
}

import type { EngineRateLimits } from '../../../shared/engine-rate-limits'
import type { CostSeries, EngineSpend } from '@kamin/bridge-contracts/engine-spend'
export type { EngineRateLimits, EngineLimitBucket, EngineLimitWindow } from '../../../shared/engine-rate-limits'
export type { CostSeries, EngineSpend } from '@kamin/bridge-contracts/engine-spend'

export interface EngineCostSummary {
  apiEquivalentUsd: number
  unpricedTokens: number
  unpricedModels: string[]
  pricesAsOf: string | null
  /** What the amount means, from the server's price table. */
  note: string
}

export interface UserSummary {
  userName: string
  activeSessions: number
  totalInputs: number
  tokens: { input: number; output: number; cacheRead: number; cacheCreation: number }
  contextTokens: number
  /** Claude responses at Anthropic API rates. */
  cost: number
  /** Engines a plan bills, by engine id: API-equivalent list price of their
   *  tokens and the tokens of models without a published price. */
  apiEquivalent?: Record<string, EngineCostSummary>
  /** Every engine's spend, one shape for all (absent on older servers). */
  costs?: Record<string, EngineSpend>
  /** The same totals per engine (absent on older servers). */
  engines?: Record<string, UserEngineSummary>
  firstSeen: string | null
  lastSeen: string | null
  /** Token flow (in + out + cache) over the last 7 / 30 days. */
  periodTokens?: { d7: number; d30: number }
}

export type { PlanUsageData as UsageData } from '../../../shared/plan-usage'
