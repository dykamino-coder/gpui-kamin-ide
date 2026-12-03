import { signal } from '@preact/signals'
import type { DashboardEngine, DashboardEngineId } from '../../../shared/dashboard-engines'
import { api } from '../services/api-client'

export const dashboardEngines = signal<DashboardEngine[]>([])
export const engineAccountsEventAt = signal(0)
export const engineInventoryState = signal<'loading' | 'ready' | 'error'>('loading')

/** Both consumers merge source observations here; request order carries no freshness. */
export function mergeEngineSnapshots(incoming: DashboardEngine[], addressed?: string): void {
  const entries = new Map(dashboardEngines.value.map((entry) => [entry.id, entry]))
  for (const next of incoming) {
    if (addressed && next.id !== addressed) continue
    const previous = entries.get(next.id)
    const accepts = (group: 'auth' | 'quotas' | 'settings' | 'statistics') => {
      const at = Date.parse(next.observedAt?.[group] ?? '')
      const known = Date.parse(previous?.observedAt?.[group] ?? '')
      return Number.isFinite(at) && (!Number.isFinite(known) || at > known)
    }
    const auth = accepts('auth'),
      quotas = accepts('quotas'),
      settings = accepts('settings'),
      statistics = accepts('statistics')
    if (!previous && !(auth && quotas && settings && statistics)) continue
    const base = previous ?? next
    const oldSnapshot = base.details?.accountSnapshot
    const snapshot = next.details?.accountSnapshot
    const merged = {
      email: null,
      plan: null,
      windows: [],
      observedAt: null,
      errors: [],
      ...oldSnapshot,
      ...(quotas ? snapshot : {}),
      ...(!auth
        ? {
            email: oldSnapshot?.email ?? null,
            plan: oldSnapshot?.plan ?? null,
            tokenExpiresAt: oldSnapshot?.tokenExpiresAt,
            signInExpiresAt: oldSnapshot?.signInExpiresAt,
          }
        : {
            email: snapshot?.email ?? null,
            plan: snapshot?.plan ?? null,
            tokenExpiresAt: snapshot?.tokenExpiresAt,
            signInExpiresAt: snapshot?.signInExpiresAt,
          }),
      // State and auth errors are derived from the merged auth group by the view.
      state: undefined,
      ...(quotas ? { errors: (snapshot?.errors ?? []).filter((error) => error !== next.account.error) } : {}),
    }
    entries.set(next.id, {
      ...base,
      ...(auth ? { cli: next.cli, account: next.account } : {}),
      ...(settings ? { enabled: next.enabled } : {}),
      observedAt: {
        ...base.observedAt,
        ...(auth ? { auth: next.observedAt!.auth } : {}),
        ...(quotas ? { quotas: next.observedAt!.quotas } : {}),
        ...(settings ? { settings: next.observedAt!.settings } : {}),
        ...(statistics ? { statistics: next.observedAt!.statistics } : {}),
      },
      details: {
        ...base.details,
        ...(settings
          ? { models: next.details?.models, defaultModel: next.details?.defaultModel, network: next.details?.network }
          : {}),
        ...(statistics ? { usage: next.details?.usage } : {}),
        ...(quotas ? { quotas: next.details?.quotas, quotasAt: next.details?.quotasAt } : {}),
        accountSnapshot: merged,
      },
    })
  }
  dashboardEngines.value = [...entries.values()]
}

export async function refreshEngineSnapshots(force = false, engine?: string): Promise<void> {
  try {
    const result = await api.getEngines(force, engine)
    mergeEngineSnapshots(result.engines, engine)
    engineInventoryState.value = 'ready'
  } catch (error) {
    if (!dashboardEngines.value.length) engineInventoryState.value = 'error'
    throw error
  }
}

export async function saveEngineEnabled(id: DashboardEngineId, enabled: boolean): Promise<void> {
  const result = await api.setEngineEnabled(id, enabled)
  dashboardEngines.value = dashboardEngines.value.map((entry) => {
    if (
      entry.id !== id ||
      !Number.isFinite(Date.parse(result.observedAt)) ||
      Date.parse(result.observedAt) <= Date.parse(entry.observedAt?.settings ?? '')
    )
      return entry
    return { ...entry, enabled: result.enabled, observedAt: { ...entry.observedAt, settings: result.observedAt } }
  })
}

export function emptyEngineInventoryMessage(): string {
  return engineInventoryState.value === 'loading'
    ? 'Loading engines…'
    : engineInventoryState.value === 'error'
      ? 'Could not load engines'
      : 'No enabled engines'
}
export const requestedTerminalCommand = signal<{ engine: DashboardEngineId; command: string } | null>(null)
export function engineLabel(id: string): string {
  return dashboardEngines.value.find((engine) => engine.id === id)?.displayName ?? id
}
