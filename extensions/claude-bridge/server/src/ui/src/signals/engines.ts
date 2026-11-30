import { signal } from '@preact/signals'
import type { DashboardEngine } from '../../../shared/dashboard-engines'

export const dashboardEngines = signal<DashboardEngine[]>([])
export function engineLabel(id: string): string {
  return dashboardEngines.value.find((engine) => engine.id === id)?.displayName ?? id
}
