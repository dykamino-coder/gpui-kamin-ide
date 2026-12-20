import type { RequestLogEntry, ServerConfig, ExtendedStats, UserTimeSeriesEntry } from '../types'
import type { PlanUsageData as UsageData } from '@kamin/bridge-contracts/plan-usage'
import type { McpUsageReport } from '@kamin/bridge-contracts/mcp-report'
import type { DashboardEngine, DashboardEngineId } from '@kamin/bridge-contracts/dashboard-engines'
import type { EngineAccountError, EngineAccountStatus, EngineDeviceLogin } from '@kamin/bridge-contracts/engine-account'
import type { NetworkCustomSnapshot, NetworkSnapshot } from '../../../shared/network-check'
import type { HttpRouteName } from '@kamin/bridge-contracts/http-routes'
import type { RouteArgs } from '@kamin/bridge-client/transport/http'
import type { SessionRow } from './session-rows'
import { callJson, callRoute, http, noteStatus } from './http'
import {
  toCodexError,
  type CodexAccountStatus,
  type CodexDeviceLogin,
  type CodexErrorInfo,
} from '../components/dashboard/codex-account-model'

/** Carries the selected account driver's plain-language error. */
export class EngineAccountApiError extends Error {
  constructor(public readonly info: EngineAccountError) {
    super(info.message)
  }
}

async function accountPost<N extends HttpRouteName>(name: N, ...args: RouteArgs<N>): Promise<unknown> {
  const answer = await callRoute(name, ...args)
  if (!answer.ok) throw new EngineAccountApiError(toCodexError(answer.data, `HTTP ${answer.status}`))
  return answer.data
}

const forced = (force: boolean) => ({ query: { force: force || undefined } })
const engine = (id: string) => ({ params: { id } })
type RequestFilter = { endpoint?: string; userName?: string; status?: string }
const engineQuery = (name: string) => (name === 'all' ? undefined : name)

export const api = {
  getNetworkCheck: () => callJson('dashboard.network.read') as Promise<NetworkSnapshot>,
  startNetworkCheck: () => callJson('dashboard.network.run') as Promise<NetworkSnapshot>,
  getCustomNetworkCheck: () => callJson('dashboard.network.custom.read') as Promise<NetworkCustomSnapshot>,
  /** `ok: false` carries the server's refusal (400: the address is not valid). */
  startCustomNetworkCheck: async (address: string) => {
    const answer = await callRoute('dashboard.network.custom.run', { json: { address } })
    return answer.ok
      ? { ok: true as const, snapshot: answer.data as NetworkCustomSnapshot }
      : { ok: false as const, status: answer.status, data: answer.data }
  },
  getEngineAccount: (id: string, force = false) =>
    callJson('engine.account', { ...engine(id), ...forced(force) }) as Promise<EngineAccountStatus>,
  getEngineLimits: (id: string, force = false) =>
    callJson('engine.limits', { ...engine(id), ...forced(force) }) as Promise<{ limits: EngineRateLimits | null }>,
  startEngineLogin: (id: string) => accountPost('engine.login', engine(id)) as Promise<EngineDeviceLogin>,
  cancelEngineLogin: (id: string) => accountPost('engine.login.cancel', engine(id)) as Promise<{ ok: true }>,
  logoutEngine: (id: string) => accountPost('engine.logout', engine(id)) as Promise<{ ok: true }>,
  getEngines: (force = false, engineId?: string) => {
    const now = new Date()
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
    const query = {
      todayStart: start.toISOString(),
      todayEnd: end.toISOString(),
      force: force || undefined,
      engine: engineId,
    }
    return callJson('dashboard.engines', { query }) as Promise<{ engines: DashboardEngine[] }>
  },
  setEngineEnabled: async (id: DashboardEngineId, enabled: boolean) => {
    const answer = await callRoute('dashboard.engine.set', { ...engine(id), json: { enabled } })
    if (!answer.ok) {
      const said = (answer.data as { error?: unknown } | null)?.error
      throw new Error(typeof said === 'string' ? said : `Could not save engine state (HTTP ${answer.status})`)
    }
    return answer.data as { id: DashboardEngineId; enabled: boolean; observedAt: string }
  },
  getMcpReport: () => callJson('dashboard.mcp-report') as Promise<McpUsageReport>,
  getSessions: () =>
    callJson('dashboard.sessions') as Promise<{
      sessions: Array<SessionRow & { durationSec: number; idleSec: number }>
      /** Dashboard event seq the list reflects; absent from older servers. */
      revision?: number
    }>,
  killSession: (id: string) =>
    callJson('dashboard.session.kill', { params: { id } }) as Promise<{ ok: boolean; id: string }>,
  getStatus: () => callJson('dashboard.status') as Promise<Record<string, unknown>>,
  getStats: () => callJson('dashboard.stats') as Promise<ExtendedStats>,
  getRequests: (limit = 50, offset = 0) =>
    callJson('dashboard.requests', { query: { limit, offset } }) as Promise<RequestLogEntry[]>,
  getFilteredRequests: (filter: RequestFilter, limit = 50, offset = 0) =>
    callJson('dashboard.requests', {
      query: {
        limit,
        offset,
        endpoint: filter.endpoint || undefined,
        userName: filter.userName || undefined,
        status: filter.status || undefined,
      },
    }) as Promise<RequestLogEntry[]>,
  getUserChat: (userName: string) =>
    callJson('dashboard.user-chat', { params: { user: userName } }) as Promise<RequestLogEntry[]>,
  getRequest: (id: string) => callJson('dashboard.request', { params: { id } }) as Promise<RequestLogEntry>,
  getConfig: () => callJson('dashboard.config') as Promise<ServerConfig>,
  refreshHealth: (prompt?: string, force = false) =>
    callJson('dashboard.health.refresh', {
      query: { prompt: prompt || undefined, force: force || undefined },
    }) as Promise<Record<string, unknown>>,
  getAccount: (force = false) => callJson('dashboard.account', forced(force)) as Promise<AccountInfo>,
  getUsage: (force = false) =>
    callJson('dashboard.usage', { query: { force: force ? 1 : undefined } }) as Promise<UsageData>,
  getAuthStatus: (force = false) =>
    callJson('dashboard.auth-status', forced(force)) as Promise<{
      loggedIn: boolean
      authMethod?: string
      apiProvider?: string
      error?: string
    }>,
  // Shared ChatGPT (codex) account of this Bridge server.
  getCodexLimits: (force = false) =>
    callJson('codex.limits', forced(force)) as Promise<{ limits: EngineRateLimits | null }>,
  getCodexAccount: (force = false) => callJson('codex.account', forced(force)) as Promise<CodexAccountStatus>,
  startCodexLogin: () => accountPost('codex.login') as Promise<CodexDeviceLogin>,
  cancelCodexLogin: () => accountPost('codex.login.cancel') as Promise<{ ok: true }>,
  logoutCodex: () => accountPost('codex.logout') as Promise<{ ok: true }>,
  clearHistory: () => callJson('dashboard.requests.clear') as Promise<{ ok: boolean }>,
  deleteByFilter: (filter: RequestFilter) =>
    callJson('dashboard.requests.delete', {
      query: {
        endpoint: filter.endpoint || undefined,
        userName: filter.userName || undefined,
        status: filter.status || undefined,
      },
    }) as Promise<{ ok: boolean; deleted: number }>,
  getUserTimeSeries: (period: string = 'day', days: number = 30) =>
    callJson('dashboard.stats.timeseries', { query: { period, days } }) as Promise<UserTimeSeriesEntry[]>,
  getUsers: (engineName: string = 'all') =>
    callJson('dashboard.users', { query: { engine: engineQuery(engineName) } }) as Promise<UserSummary[]>,
  getUsersWithBuild: async (engineName: string = 'all'): Promise<{ list: UserSummary[]; building: number | null }> => {
    const response = await http().callResponse('dashboard.users', { query: { engine: engineQuery(engineName) } })
    const text = await response.text()
    noteStatus(response.status)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const pct = response.headers.get('X-Stats-Building')
    return { list: JSON.parse(text) as UserSummary[], building: pct == null ? null : Number(pct) }
  },
  getCosts: (days: number, engineName: string = 'all') =>
    callJson('dashboard.costs', {
      query: { days, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, engine: engineQuery(engineName) },
    }) as Promise<CostSeries>,
  getUserRequests: (userName: string, limit = 50) =>
    callJson('dashboard.user.requests', { params: { user: userName }, query: { limit } }) as Promise<RequestLogEntry[]>,

  // Proxy settings
  getProxySettings: () => callJson('dashboard.proxy.read') as Promise<ProxySettings>,
  updateProxySettings: (settings: Partial<ProxySettings>) =>
    callJson('dashboard.proxy.update', { json: settings }) as Promise<ProxySettings>,
  resetProxySettings: () => callJson('dashboard.proxy.reset') as Promise<ProxySettings>,
  updateToken: (id: string, patch: { name?: string }) => callJson('token.update', { params: { id }, json: patch }),
  uploadCaCert: (input: File | string) => {
    const form = new FormData()
    if (typeof input === 'string') form.append('pem', input)
    else form.append('cert', input)
    return callJson('dashboard.proxy.cert', { form }) as Promise<
      ProxySettings & { path: string; certificates: CaCertificateInfo[] }
    >
  },
  getCaCertInfo: () =>
    callJson('dashboard.proxy.certInfo') as Promise<{
      path: string | null
      certificates: CaCertificateInfo[]
      error?: string
    }>,
}

export interface CaCertificateInfo {
  subject: string
  issuer: string
  validFrom: string
  validTo: string
  fingerprint: string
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

export type { PlanUsageData as UsageData } from '@kamin/bridge-contracts/plan-usage'
