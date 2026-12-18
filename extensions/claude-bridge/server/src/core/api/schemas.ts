import { z } from 'zod'
import { ADMIN_ENGINES } from '../engine/engines'
import type { DashboardEngine } from '@kamin/bridge-contracts/dashboard-engines'
import type { NetworkCustomSnapshot, NetworkSnapshot } from '../../shared/network-check'

export const str = z.string()
export const num = z.number()
export const bool = z.boolean()
export const nullableString = str.nullable()
const networkRoute = z.object({
  enabled: bool,
  address: nullableString,
  source: str,
  applies: bool,
  tlsVerify: bool,
  chain: str.optional(),
})
export const networkSnapshot = z.object({
  id: nullableString,
  running: bool,
  startedAt: nullableString,
  finishedAt: nullableString,
  currentProxy: networkRoute,
  groups: z.array(
    z.object({
      id: str,
      name: str,
      icon: z.object({ paths: z.array(str) }).nullable(),
      route: networkRoute,
      rows: z.array(
        z.object({
          id: str,
          url: str,
          purpose: str,
          required: bool,
          actor: z.enum(['server', 'admin-browser']),
          method: z.enum(['GET', 'POST']),
          expectedStatuses: z.array(num),
          responseChecks: z
            .array(z.object({ path: str, value: z.union([str, num]), contains: bool.optional() }))
            .optional(),
          headers: z.record(str, str).optional(),
          body: str.optional(),
          notice: str.optional(),
          anyResponse: bool.optional(),
          route: networkRoute,
          state: z.enum(['idle', 'queued', 'running', 'done']),
          result: z
            .object({
              reachable: bool,
              stage: z.enum([
                'Configuration',
                'Proxy DNS',
                'Proxy TCP',
                'Proxy TLS',
                'Proxy CONNECT',
                'DNS',
                'TCP',
                'TLS',
                'HTTP',
              ]),
              code: nullableString,
              error: nullableString,
              status: num.nullable(),
              elapsedMs: num,
              checkedAt: str,
              dns: str,
              tcp: bool,
              tls: bool.nullable(),
              certificate: z
                .object({
                  subject: str,
                  issuer: str,
                  validFrom: str,
                  validTo: str,
                  fingerprint: str,
                  authorized: bool,
                  error: nullableString,
                })
                .nullable(),
            })
            .nullable(),
        }),
      ),
    }),
  ),
}) satisfies z.ZodType<NetworkSnapshot>
export const networkCustomSnapshot = networkSnapshot.extend({
  address: nullableString,
}) satisfies z.ZodType<NetworkCustomSnapshot>
export const dashboardEngineId = z.enum(ADMIN_ENGINES.map((engine) => engine.id))
const engineTimes = z.object({
  auth: str,
  quotas: str,
  settings: str,
  statistics: str,
  models: str,
  defaultModel: str,
  cli: str,
  network: str,
})
const engineIdentity = z.object({
  email: nullableString,
  plan: nullableString,
  tokenExpiresAt: nullableString.optional(),
  signInExpiresAt: nullableString.optional(),
})
const engineSnapshot = engineIdentity.extend({
  state: z.enum(['signed-out', 'signed-in-empty', 'signed-in-limits', 'request-error', 'cli-unavailable']).optional(),
  usageAllowed: bool.nullable().optional(),
  credits: z.object({ hasCredits: bool, unlimited: bool, balance: nullableString }).nullable().optional(),
  reached: z.array(z.object({ scope: str, reason: str })).optional(),
  notReported: z.array(z.object({ id: str, label: str, cli: str, detail: str })).optional(),
  windows: z.array(
    z.object({
      id: str,
      label: str,
      scope: str,
      usedPercent: num,
      resetsAt: nullableString,
      resetText: nullableString.optional(),
      stale: bool.optional(),
    }),
  ),
  observedAt: nullableString,
  errors: z.array(str),
})
export const dashboardEngine = z.object({
  id: dashboardEngineId,
  displayName: str,
  color: str,
  icon: z.object({ paths: z.array(str) }),
  console: z.object({
    title: str,
    commands: z.array(
      z.intersection(
        z.object({ label: str, icon: str, notice: str.optional() }),
        z.union([z.object({ launch: str }), z.object({ account: z.enum(['login', 'logout']) })]),
      ),
    ),
  }),
  loginCommand: nullableString,
  accountSource: z.literal('dashboard-account').nullable(),
  runnable: bool,
  enabled: bool,
  observedAt: engineTimes,
  capabilities: z.object({
    login: z.enum(['terminal', 'device-code', 'pending']),
    models: z.enum(['history', 'catalog', 'pending']),
    quotas: z.enum(['available', 'pending']),
    usage: z.enum(['available', 'pending']),
    settings: z.enum(['shared', 'pending']),
    cliUpdate: z.literal(false),
    hooks: z.literal(false),
    plugins: z.literal(false),
    permissions: z.literal(false),
  }),
  cli: z.object({ available: bool, version: nullableString, reason: nullableString, observedAt: str.optional() }),
  account: z.object({ loggedIn: bool.nullable(), error: nullableString }),
  details: z
    .object({
      models: num.optional(),
      defaultModel: str.optional(),
      accountSnapshot: engineSnapshot.optional(),
      authSnapshot: engineIdentity.optional(),
      quotaSnapshot: engineSnapshot.optional(),
      observedAt: engineTimes.partial().optional(),
      quotas: z
        .array(z.object({ label: str, description: str.optional(), remaining: num, limit: num, unit: str }))
        .optional(),
      quotasAt: str.optional(),
      usage: z.object({ inputTokens: num, outputTokens: num }).optional(),
      statisticsError: str.optional(),
      network: z.object({ proxy: bool, tlsVerify: bool.optional() }).optional(),
    })
    .optional(),
}) satisfies z.ZodType<DashboardEngine>
// Values arrive through JSON.parse (or Response.json), so {} is precisely the
// JSON-valued extension contract, without recursive local $refs in OpenAPI.
export const json = z.unknown()
export const object = z.record(str, json)
export const numbers = z.record(str, num)
export const ok = z.object({ ok: z.literal(true) })
export const error = z.looseObject({ error: z.union([str, object]) })
export const sessionCounts = z.object({ total: num, active: num })
export const tokenIdentity = z.object({ id: str, name: str, createdAt: str })
export const token = tokenIdentity.extend({
  token: str.describe(
    'Dashboard list/rename: full value for an admin session bearer, masked otherwise. Creation/recovery and development fixtures return the full value.',
  ),
})
export const tokenName = z.object({ name: str.trim().min(1) })
export const streaming = z.object({
  enabled: bool,
  showSideQuests: bool,
  showThinkingStream: bool,
  captureRequestBodies: bool,
})
export const proxy = z.object({
  httpProxy: nullableString,
  httpsProxy: nullableString,
  noProxy: nullableString,
  caCert: nullableString,
})
export const settings = proxy.extend({
  maxConcurrent: num,
  maxConcurrentOpus: num,
  maxConcurrentSonnet: num,
  maxConcurrentHaiku: num,
  logLevel: str,
  loopDetection: bool,
  loopMinRepeats: num,
  keepToolResults: num,
  toolResultMax: num,
  compression: bool,
  maxRequests: num,
  sessionCache: bool,
})
export const settingsPatch = z.object({
  httpProxy: nullableString.optional(),
  httpsProxy: nullableString.optional(),
  noProxy: nullableString.optional(),
  caCert: nullableString.optional(),
  logLevel: nullableString.optional(),
  maxRequests: num.int().positive().optional(),
})
export const account = z.object({
  email: nullableString,
  plan: nullableString,
  organization: nullableString,
  expiresAt: num.nullable(),
  loginExpiresAt: nullableString,
  displayName: nullableString,
  error: str.optional(),
})
export const deviceLogin = z.object({ loginId: str, verificationUrl: str, userCode: str, startedAt: num })
export const codexError = z.looseObject({ message: str })
export const codexAccount = z.object({
  loggedIn: bool,
  email: nullableString,
  planType: nullableString,
  accountType: nullableString,
  pendingLogin: deviceLogin.nullable(),
  error: codexError.nullable(),
  checkFailed: bool.optional(),
})
const limitWindow = z.object({ usedPercent: num, windowMinutes: num.nullable(), resetsAt: num.nullable() }).nullable()
export const codexLimits = z.object({
  limits: z
    .object({
      buckets: z.array(
        z.object({
          id: nullableString,
          name: nullableString,
          primary: limitWindow,
          secondary: limitWindow,
          reached: nullableString,
        }),
      ),
      credits: z.object({ hasCredits: bool, unlimited: bool, balance: nullableString }).nullable(),
      planType: nullableString,
      usageAllowed: bool.nullable(),
      readAt: num,
    })
    .nullable(),
})
const projection = z.object({ percent: num, resets: str }).nullable()
export const usage = z.object({
  windows: z.array(
    z.object({
      id: str,
      label: str,
      model: str.optional(),
      percent: num,
      resetsAt: nullableString,
      resetText: nullableString,
      observedAt: str,
      source: z.enum(['control', 'statusline', 'tui-compatibility']),
      freshness: z.enum(['fresh', 'stale']),
      reason: nullableString,
    }),
  ),
  observedAt: str,
  attemptedAt: str,
  source: z.enum(['control', 'statusline', 'tui-compatibility', 'unavailable']),
  claudeCodeVersion: nullableString,
  state: z.enum(['complete', 'partial', 'unavailable']),
  reason: nullableString,
  diagnostics: z.object({ missing: z.array(str), finalScreenLines: num, outputLimited: bool }),
  extra: nullableString,
  session: projection,
  weekAll: projection,
  weekSonnet: projection,
  timestamp: str,
})
export const requestLog = z.looseObject({
  id: str,
  timestamp: str,
  endpoint: str,
  method: str,
  pluginId: str.optional(),
  model: str,
  userName: str.optional(),
  durationMs: num,
  inputTokens: num,
  outputTokens: num,
  cacheReadTokens: num,
  cacheWriteTokens: num,
  toolsUsed: z.array(str),
  status: z.enum(['success', 'error', 'streaming', 'cancelled']),
  statusCode: num,
  error: str.optional(),
  requestBody: json.optional(),
  responseText: str.optional(),
  isUserRequest: bool.optional(),
  userMessage: str.optional(),
  sessionKey: str.optional(),
})
const counts = { userMessages: num, assistantMessages: num, contextTokens: num, totalTokens: num }
export const session = z.object({
  id: str,
  userName: str,
  tokenId: str,
  // Every registered engine's chats are listed, an Antigravity one too.
  engine: dashboardEngineId,
  cwd: str,
  state: str,
  createdAt: str,
  lastActivityAt: str,
  mcpCallCount: num,
  inputCount: num,
  ...counts,
  mcpInitialized: bool,
  mcpLastError: nullableString,
  mcpLog: z.array(object),
  cpuPercent: num.nullable(),
  memBytes: num.nullable(),
  durationSec: num,
  idleSec: num,
  attached: bool,
  detachedForSec: num.nullable(),
})
export const archivedSession = z.object({
  sessionId: str,
  title: nullableString,
  folder: nullableString,
  startedAt: nullableString,
  lastActivityAt: nullableString,
  engines: z.array(str),
  userMessages: num,
  assistantMessages: num,
  compactCount: num,
  inTokens: num,
  cacheReadTokens: num,
  cacheWriteTokens: num,
  outTokens: num,
  contextTokens: num,
  model: nullableString,
  jsonlPath: nullableString,
  jsonlAvailable: bool,
})
export const models = z.array(z.object({ name: str, engine: str.optional(), in: num, out: num, pct: num }))
export const card = z.object({
  sessions: num,
  userMessages: num,
  assistantMessages: num,
  totalTokens: num,
  favoriteModel: nullableString,
  models,
  engines: object.optional(),
  activeDays: num,
  longestStreak: num,
  peakHour: num.nullable(),
  days: z.array(z.tuple([str, num, num, num, num, numbers])),
})
export const overview = z.object({
  range: str,
  engine: str,
  engines: object,
  sessions: num,
  userMessages: num,
  assistantMessages: num,
  totalTokens: num,
  favoriteModel: nullableString,
  models,
  hourly: z.array(
    z.object({
      utcHour: str,
      model: nullableString,
      sessionId: str.optional(),
      userMessages: num,
      assistantMessages: num,
      tokens: num,
    }),
  ),
  dailySessions: z.array(z.object({ date: str, sessions: num })).optional(),
})
const mcpMetrics = {
  schemaBytes: num,
  observedSessions: num,
  unusedSessions: num,
  incompleteSessions: num,
  calls: num,
  lastCall: nullableString,
  wastedBytes: num,
}
const breakdown = z.array(z.object({ ...mcpMetrics, userName: str, project: str }))
export const mcpReport = z.object({
  rows: z.array(z.object({ ...mcpMetrics, toolName: str, source: str, breakdown })),
  servers: z.array(z.object({ ...mcpMetrics, source: str, toolCount: num, breakdown })),
  sessionLimit: num,
  observedSessions: num,
  wastedBytes: num,
})
export const user = z.object({
  userName: str,
  activeSessions: num,
  totalInputs: num,
  tokens: z.object({ input: num, output: num, cacheRead: num, cacheCreation: num }),
  contextTokens: num,
  cost: num,
  /** Plan-billed engines' API-equivalent cost, by engine id. */
  apiEquivalent: object,
  /** Every engine's spend by engine id (dashboard/controllers/engine-spend.ts). */
  costs: z.record(
    str,
    z.lazy(() => engineSpend),
  ),
  engines: object,
  firstSeen: nullableString,
  lastSeen: nullableString,
  periodTokens: z.object({ d7: num, d30: num }),
})

export const engineSpend = z.object({
  usd: num,
  reportedUsd: num,
  estimated: z.boolean(),
  unpricedTokens: num,
  unpricedModels: z.array(str),
  pricesAsOf: nullableString,
  note: str,
  basis: str,
})
export const costSeries = z.object({
  ready: z.boolean(),
  building: num.optional(),
  since: str,
  engines: z.record(str, engineSpend),
  hours: z.array(z.object({ hour: str, engine: str, usd: num })),
})

export const forceQuery = z.object({ force: z.enum(['true', 'false', '1', '0']).optional() })
export const engineQuery = z.object({ engine: z.enum(['all', ...ADMIN_ENGINES.map((engine) => engine.id)]).optional() })
export const integerQuery = str.regex(/^-?\d+$/).describe('Integer encoded as a query string')
export const pageQuery = z.object({ limit: integerQuery.optional(), offset: integerQuery.optional() })
export const statsQuery = engineQuery.extend({
  range: z.enum(['all', '30d', '7d']).optional(),
  token: str.optional(),
  agg: z.literal('hm').optional(),
  tz: integerQuery.optional(),
})
export const timeseriesQuery = engineQuery.extend({
  period: z.enum(['hour', 'day', 'week', 'month', 'quarter', 'year']).optional(),
  days: integerQuery.optional(),
})
