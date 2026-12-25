import { expect, it } from 'vitest'
import { ADMIN_ENGINES } from '../../../core/engine/engines'
import type { DashboardEngine } from '@kamin/bridge-contracts/dashboard-engines'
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

const references = new Map<string, DashboardEngine>()
/** What read number `read` of every source of engine `id` returned. */
function referenceRead(id: DashboardEngine['id'], read: number): DashboardEngine {
  const key = `${id}/${read}`
  if (!references.has(key))
    references.set(
      key,
      observation(
        id,
        groups.map(() => read),
      ),
    )
  return references.get(key)!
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
    // Reference: the newest actual read of each source so far, by read number;
    // its content is that read's own, never taken from a response label.
    const latest = new Map<string, number>()
    // Request starts and completions have no relation to the source read clocks.
    // Each source of one response is independently a cache hit (an earlier
    // read) or a fresh read: a stale model next to fresh settings and version.
    const requests = Array.from({ length: 24 }, (_, start) => {
      const addressed = random(2) ? ADMIN_ENGINES[random(ADMIN_ENGINES.length)]!.id : undefined
      const reads = ADMIN_ENGINES.map(() => groups.map(() => (random(2) ? random(8) : 8 + random(8))))
      const engines = ADMIN_ENGINES.map(({ id }, e) => observation(id, reads[e]!))
      for (const read of reads.flat())
        coverage.add(`${addressed ? 'addressed' : 'general'}/${read < 8 ? 'cache' : 'fresh'}`)
      if (reads.some((group) => group.some((read) => read < 8) && group.some((read) => read >= 8)))
        coverage.add('mixed response')
      return { start, addressed, engines, reads }
    })
    for (let i = requests.length - 1; i > 0; i--) {
      const j = random(i + 1)
      ;[requests[i], requests[j]] = [requests[j]!, requests[i]!]
    }
    for (const [step, request] of requests.entries()) {
      mergeEngineSnapshots(request.engines, request.addressed)
      request.engines.forEach((engine, e) => {
        if (request.addressed && request.addressed !== engine.id) return
        groups.forEach((group, g) => {
          const key = `${engine.id}/${group}`
          latest.set(key, Math.max(latest.get(key) ?? -1, request.reads[e]![g]!))
        })
      })
      // After every response, not only at the end: a step back that a later
      // response hides is still a regression the user saw.
      for (const engine of dashboardEngines.value) {
        for (const group of groups) {
          const read = latest.get(`${engine.id}/${group}`)!
          const reference = referenceRead(engine.id, read)
          const shown = { at: engine.observedAt![group], data: JSON.stringify(payload(engine, group) ?? null) }
          const wanted = { at: reference.observedAt![group], data: JSON.stringify(payload(reference, group) ?? null) }
          // Plain comparison first: toEqual on every step of 2400 sequences is slow.
          if (shown.at !== wanted.at || shown.data !== wanted.data)
            expect(shown, `sequence ${sequence}, step ${step}, ${engine.id}/${group}`).toEqual(wanted)
        }
      }
    }
    for (const engine of dashboardEngines.value) {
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
  expect(coverage.size).toBe(5)
}, 30_000)
