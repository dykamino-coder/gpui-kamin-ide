import { signal } from '@preact/signals'
import type { DashboardEngine, DashboardEngineId } from '../../../shared/dashboard-engines'

export const dashboardEngines = signal<DashboardEngine[]>([])
export const engineAccountsEventAt = signal(0)
export const engineInventoryState = signal<'loading' | 'ready' | 'error'>('loading')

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
