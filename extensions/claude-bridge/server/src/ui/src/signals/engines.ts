import { signal } from '@preact/signals'
import type { DashboardEngine, DashboardEngineId } from '../../../shared/dashboard-engines'

export const dashboardEngines = signal<DashboardEngine[]>([])
export const requestedTerminalCommand = signal<{ engine: DashboardEngineId; command: string } | null>(null)
export function engineLabel(id: string): string {
  return dashboardEngines.value.find((engine) => engine.id === id)?.displayName ?? id
}
