import { beforeEach, expect, it, vi } from 'vitest'
import { ADMIN_ENGINES } from '../../../core/engine/engines'
import type { DashboardEngine } from '@kamin/bridge-contracts/dashboard-engines'
import { api } from '../services/api-client'
import { dashboardEngines, refreshEngineSnapshots } from './engines'

vi.mock('../services/api-client', () => ({ api: { getEngines: vi.fn() } }))

const older = '2026-12-03T01:00:00.000Z'
const newer = '2026-12-03T02:00:00.000Z'
const groups = ['auth', 'quotas', 'settings', 'statistics'] as const
function snapshot(id: DashboardEngine['id'], at: string, fresh: boolean): DashboardEngine {
  const descriptor = ADMIN_ENGINES.find((engine) => engine.id === id)!
  return {
    ...descriptor,
    capabilities: descriptor.admin,
    enabled: !fresh,
    cli: { available: true, version: null, reason: null },
    account: { loggedIn: !fresh, error: null },
    observedAt: {
      auth: at,
      quotas: at,
      settings: at,
      statistics: at,
      models: at,
      defaultModel: at,
      cli: at,
      network: at,
    },
    details: {
      models: fresh ? 42 : 12,
      usage: { inputTokens: fresh ? 42 : 12, outputTokens: 0 },
      accountSnapshot: {
        email: fresh ? 'new@example.com' : 'old@example.com',
        plan: null,
        errors: [],
        observedAt: at,
        windows: [
          { id: 'weekly', label: 'Weekly limit', scope: 'All models', usedPercent: fresh ? 42 : 12, resetsAt: null },
        ],
      },
    },
  }
}
beforeEach(() => {
  dashboardEngines.value = []
  vi.clearAllMocks()
})

for (const { id } of ADMIN_ENGINES)
  for (const group of groups)
    for (const addressedFirst of [false, true])
      for (const firstCompletesFirst of [false, true])
        it(`${id}/${group}/store: start addressed=${addressedFirst}, finish first=${firstCompletesFirst}`, async () => {
          const cached = snapshot(id, older, false)
          const forced = snapshot(id, older, false)
          // Only this group was observed again; a newer quota must not gate another group.
          forced.observedAt![group] = newer
          if (group === 'auth') {
            forced.account.loggedIn = false
            forced.details!.accountSnapshot!.email = 'new@example.com'
          }
          if (group === 'quotas') forced.details!.accountSnapshot!.windows[0]!.usedPercent = 42
          if (group === 'settings') {
            forced.enabled = false
            forced.details!.models = 42
          }
          if (group === 'statistics') forced.details!.usage!.inputTokens = 42
          const pending: Array<(value: { engines: DashboardEngine[] }) => void> = []
          vi.mocked(api.getEngines).mockImplementation(() => new Promise((resolve) => pending.push(resolve)))
          const first = refreshEngineSnapshots(addressedFirst, addressedFirst ? id : undefined)
          const second = refreshEngineSnapshots(!addressedFirst, addressedFirst ? undefined : id)
          const results = addressedFirst ? [forced, cached] : [cached, forced]
          const order = firstCompletesFirst ? [0, 1] : [1, 0]
          for (const index of order) {
            pending[index]!({ engines: [results[index]!] })
            await Promise.resolve()
          }
          await Promise.all([first, second])
          const actual = dashboardEngines.value[0]!
          expect(actual.account.loggedIn).toBe(group === 'auth' ? false : true)
          expect(actual.enabled).toBe(group !== 'settings')
          expect(actual.details!.quotaSnapshot!.windows[0]!.usedPercent).toBe(group === 'quotas' ? 42 : 12)
          expect(actual.details!.usage!.inputTokens).toBe(group === 'statistics' ? 42 : 12)
          expect(actual.details!.authSnapshot!.email).toBe(group === 'auth' ? 'new@example.com' : 'old@example.com')
          if (group === 'auth') expect(actual.details!.accountSnapshot!.state).toBe('signed-out')
        })

it('rejects an unstamped group and ignores foreign engines in an addressed reply', async () => {
  dashboardEngines.value = [snapshot('claude', newer, true)]
  const unstamped = snapshot('claude', older, false)
  unstamped.observedAt = undefined
  vi.mocked(api.getEngines).mockResolvedValue({ engines: [unstamped, snapshot('codex', newer, true)] })
  await refreshEngineSnapshots(true, 'claude')
  expect(dashboardEngines.value).toHaveLength(1)
  expect(dashboardEngines.value[0]!.enabled).toBe(false)
})
