import { expect } from 'vitest'
import { ADMIN_ENGINES } from '../../../core/engine/engines'
import type { DashboardEngine, EngineObservationGroup } from '../../../shared/dashboard-engines'

export const older = '2026-12-03T01:00:00.000Z'
export const newer = '2026-12-03T02:00:00.000Z'
export const groups = ['auth', 'quotas', 'settings', 'statistics'] as const
export const cases = ADMIN_ENGINES.flatMap(({ id }) =>
  groups.flatMap((group) =>
    [false, true].flatMap((addressedFirst) =>
      [false, true].map((firstCompletesFirst) => ({ id, group, addressedFirst, firstCompletesFirst })),
    ),
  ),
)

export function snapshot(id: DashboardEngine['id'], group?: EngineObservationGroup): DashboardEngine {
  const descriptor = ADMIN_ENGINES.find((engine) => engine.id === id)!
  return {
    ...descriptor,
    capabilities: descriptor.admin,
    enabled: group !== 'settings',
    cli: { available: true, version: null, reason: null },
    account: { loggedIn: group !== 'auth', error: null },
    observedAt: {
      auth: older,
      quotas: older,
      settings: older,
      statistics: older,
      ...(group ? { [group]: newer } : {}),
    },
    details: {
      models: group === 'settings' ? 42 : 12,
      usage: { inputTokens: group === 'statistics' ? 42 : 12, outputTokens: 0 },
      accountSnapshot: {
        email: group === 'auth' ? 'new@example.com' : 'old@example.com',
        plan: null,
        errors: [],
        observedAt: group === 'quotas' ? newer : older,
        windows: [
          {
            id: 'weekly',
            label: 'Weekly limit',
            scope: 'All models',
            usedPercent: group === 'quotas' ? 42 : 12,
            resetsAt: null,
          },
        ],
      },
    },
  }
}

export function expectSnapshot(actual: DashboardEngine, group: EngineObservationGroup): void {
  expect(actual.account.loggedIn).toBe(group !== 'auth')
  expect(actual.enabled).toBe(group !== 'settings')
  expect(actual.details!.models).toBe(group === 'settings' ? 42 : 12)
  expect(actual.details!.accountSnapshot!.windows[0]!.usedPercent).toBe(group === 'quotas' ? 42 : 12)
  expect(actual.details!.usage!.inputTokens).toBe(group === 'statistics' ? 42 : 12)
  expect(actual.details!.accountSnapshot!.email).toBe(group === 'auth' ? 'new@example.com' : 'old@example.com')
}
