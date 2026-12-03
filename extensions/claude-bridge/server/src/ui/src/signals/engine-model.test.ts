import { expect, it } from 'vitest'
import { ADMIN_ENGINES } from '../../../core/engine/engines'
import type { DashboardEngine } from '../../../shared/dashboard-engines'
import { dashboardEngines, mergeEngineSnapshots } from './engines'

const groups = ['auth', 'quotas', 'settings', 'statistics', 'models', 'defaultModel', 'cli', 'network'] as const
type Group = (typeof groups)[number]

// Independent reference: select a whole payload for each source, never combine its fields.
function payload(engine: DashboardEngine, group: Group): unknown {
  const d = engine.details
  switch (group) {
    case 'auth':
      return [engine.account, d?.authSnapshot]
    case 'quotas':
      return [d?.quotaSnapshot, d?.quotas, d?.quotasAt]
    case 'settings':
      return engine.enabled
    case 'statistics':
      return [d?.usage, d?.statisticsError]
    case 'models':
      return d?.models
    case 'defaultModel':
      return d?.defaultModel
    case 'cli':
      return engine.cli
    case 'network':
      return d?.network
  }
}

function observation(id: DashboardEngine['id'], reads: number[]): DashboardEngine {
  const descriptor = ADMIN_ENGINES.find((entry) => entry.id === id)!
  const [auth, quota, settings, stats, models, defaults, cli, network] = reads as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ]
  const at = (read: number) => new Date(Date.UTC(2026, 11, 3) + read * 1000).toISOString()
  return {
    ...descriptor,
    capabilities: descriptor.admin,
    observedAt: Object.fromEntries(groups.map((group, i) => [group, at(reads[i]!)])),
    account: { loggedIn: auth % 3 === 0 ? null : auth % 3 === 1, error: auth % 3 === 0 ? `auth-${auth}` : null },
    enabled: settings % 2 === 0,
    cli: {
      available: cli % 3 !== 0,
      version: cli % 3 === 0 ? null : `${cli}`,
      reason: cli % 3 === 0 ? 'Not installed' : null,
      observedAt: at(cli),
    },
    details: {
      authSnapshot: {
        email: auth % 2 ? `user-${auth}@example.com` : null,
        plan: auth % 2 ? `auth-${auth}` : null,
        ...(auth % 3 ? { signInExpiresAt: at(auth + 100) } : {}),
      },
      quotaSnapshot: {
        email: null,
        plan: `quota-${quota}`,
        observedAt: at(quota),
        errors: quota % 3 ? [] : [`error-${quota}`],
        windows:
          quota % 2
            ? [
                {
                  id: 'weekly',
                  label: 'Weekly limit',
                  scope: 'All models',
                  usedPercent: quota,
                  resetsAt: at(quota + 10),
                },
              ]
            : [],
        ...(quota % 2
          ? { credits: { hasCredits: true, unlimited: false, balance: `${quota}` } }
          : { notReported: [{ id: 'weekly', label: 'Weekly limit', cli: 'fixture', detail: `missing-${quota}` }] }),
      },
      ...(quota % 2
        ? { quotas: [{ label: 'quota', remaining: quota, limit: 100, unit: '%' }], quotasAt: at(quota) }
        : {}),
      ...(stats % 2
        ? { usage: { inputTokens: stats, outputTokens: stats + 1 } }
        : { statisticsError: `stats-${stats}` }),
      ...(models % 2 ? { models } : {}),
      ...(defaults % 2 ? { defaultModel: `model-${defaults}` } : {}),
      ...(network % 2 ? { network: { proxy: network % 3 === 0, ...(network % 3 ? { tlsVerify: false } : {}) } } : {}),
    },
  }
}

it('matches latest actual source reads across 2400 seeded response interleavings', () => {
  let seed = 0x1392ad02
  const random = (limit: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((seed / 0x100000000) * limit)
  }
  const coverage = new Set<string>()
  for (let sequence = 0; sequence < 2400; sequence++) {
    dashboardEngines.value = []
    const expected = new Map<string, { at: string; data: unknown }>()
    // Request starts and completions have no relation to the source read clocks.
    const requests = Array.from({ length: 24 }, (_, start) => {
      const addressed = random(2) ? ADMIN_ENGINES[random(ADMIN_ENGINES.length)]!.id : undefined
      const cached = random(2) === 0
      const engines = ADMIN_ENGINES.map(({ id }) =>
        observation(
          id,
          groups.map(() => (cached ? random(8) : 8 + random(8))),
        ),
      )
      coverage.add(`${addressed ? 'addressed' : 'general'}/${cached ? 'cache' : 'fresh'}`)
      return { start, addressed, engines }
    })
    for (let i = requests.length - 1; i > 0; i--) {
      const j = random(i + 1)
      ;[requests[i], requests[j]] = [requests[j]!, requests[i]!]
    }
    for (const request of requests) {
      mergeEngineSnapshots(request.engines, request.addressed)
      for (const engine of request.engines) {
        if (request.addressed && request.addressed !== engine.id) continue
        for (const group of groups) {
          const key = `${engine.id}/${group}`
          const at = engine.observedAt![group]!
          if (!expected.has(key) || at > expected.get(key)!.at) expected.set(key, { at, data: payload(engine, group) })
        }
      }
    }
    for (const engine of dashboardEngines.value) {
      for (const group of groups) {
        const reference = expected.get(`${engine.id}/${group}`)!
        expect(
          { at: engine.observedAt![group], data: payload(engine, group) },
          `sequence ${sequence}, ${engine.id}/${group}`,
        ).toEqual(reference)
      }
      // Projection must also clear omitted quota metadata, not inherit a former presentation.
      const snapshot = engine.details!.accountSnapshot!
      if (engine.account.loggedIn === true && engine.cli.available) {
        expect(snapshot.notReported).toEqual(engine.details!.quotaSnapshot!.notReported)
        expect(snapshot.credits).toEqual(engine.details!.quotaSnapshot!.credits)
        expect(snapshot.plan).toBe(engine.details!.authSnapshot!.plan ?? engine.details!.quotaSnapshot!.plan)
      }
    }
    expect(dashboardEngines.value).toHaveLength(ADMIN_ENGINES.length)
  }
  expect(coverage.size).toBe(4)
}, 30_000)
