import { signal } from '@preact/signals'
import type { DashboardEngine, DashboardEngineId } from '@kamin/bridge-contracts/dashboard-engines'
import { api } from '../services/api-client'
import { mergeEngineObservation } from '@kamin/bridge-contracts/engine-observations'

export const dashboardEngines = signal<DashboardEngine[]>([])
export const engineAccountsEventAt = signal(0)
export const engineInventoryState = signal<'loading' | 'ready' | 'error'>('loading')

/** Both consumers merge source observations here; request order carries no freshness. */
export function mergeEngineSnapshots(incoming: DashboardEngine[], addressed?: string): void {
  const entries = new Map(dashboardEngines.value.map((entry) => [entry.id, entry]))
  for (const next of incoming) {
    if (addressed && next.id !== addressed) continue
    const merged = mergeEngineObservation(entries.get(next.id), next)
    if (merged) entries.set(next.id, merged)
  }
  dashboardEngines.value = [...entries.values()]
}

let reading: Promise<void> | undefined

/** For a page without the engine cards, which names and colors engines all the same. */
export function readEnginesOnce(): void {
  if (!dashboardEngines.value.length) void refreshEngineSnapshots().catch(() => {})
}

/** Everyone who needs all engines as they are now shares one request. */
export function refreshEngineSnapshots(force = false, engine?: string): Promise<void> {
  if (force || engine) return readEngines(force, engine)
  reading ??= readEngines(false).finally(() => {
    reading = undefined
  })
  return reading
}

async function readEngines(force: boolean, engine?: string): Promise<void> {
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
