import { expect } from 'vitest'
import { ADMIN_ENGINES } from '../../core/engine/engines'
import {
  ENGINE_OBSERVATION_GROUPS,
  type DashboardEngine,
  type EngineObservationGroup,
} from '@kamin/bridge-contracts/dashboard-engines'

export const older = '2026-12-03T01:00:00.000Z'
export const newer = '2026-12-03T02:00:00.000Z'
export const groups = ENGINE_OBSERVATION_GROUPS
export const cases = ADMIN_ENGINES.flatMap(({ id }) =>
  groups.flatMap((group) =>
    [false, true].flatMap((addressedFirst) =>
      [false, true].map((firstCompletesFirst) => ({ id, group, addressedFirst, firstCompletesFirst })),
    ),
  ),
)

export function snapshot(id: DashboardEngine['id'], group?: EngineObservationGroup): DashboardEngine {
  const descriptor = ADMIN_ENGINES.find((engine) => engine.id === id)!
  const result: DashboardEngine = {
    ...descriptor,
    capabilities: descriptor.admin,
    enabled: group !== 'settings',
    cli: { available: true, version: group === 'cli' ? '2' : '1', reason: null },
    account: { loggedIn: group !== 'auth', error: null },
    observedAt: {
      auth: older,
      quotas: older,
      settings: older,
      statistics: older,
      models: older,
      defaultModel: older,
      cli: older,
      network: older,
      ...(group ? { [group]: newer } : {}),
    },
    details: {
      models: group === 'models' ? 42 : 12,
      defaultModel: group === 'defaultModel' ? 'new' : 'old',
      network: { proxy: group === 'network' },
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
  result.details!.authSnapshot = {
    email: result.details!.accountSnapshot!.email,
    plan: result.details!.accountSnapshot!.plan,
  }
  result.details!.quotaSnapshot = result.details!.accountSnapshot
  return result
}

export function expectSnapshot(actual: DashboardEngine, group: EngineObservationGroup): void {
  expect(actual.account.loggedIn).toBe(group !== 'auth')
  expect(actual.enabled).toBe(group !== 'settings')
  expect(actual.details!.models).toBe(group === 'models' ? 42 : 12)
  expect(actual.details!.defaultModel).toBe(group === 'defaultModel' ? 'new' : 'old')
  expect(actual.cli.version).toBe(group === 'cli' ? '2' : '1')
  expect(actual.details!.network!.proxy).toBe(group === 'network')
  expect(actual.details!.quotaSnapshot!.windows[0]!.usedPercent).toBe(group === 'quotas' ? 42 : 12)
  expect(actual.details!.usage!.inputTokens).toBe(group === 'statistics' ? 42 : 12)
  expect(actual.details!.authSnapshot!.email).toBe(group === 'auth' ? 'new@example.com' : 'old@example.com')
}
