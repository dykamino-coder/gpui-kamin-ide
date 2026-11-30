import type { DashboardEngineId } from '../../shared/dashboard-engines'
import { getSetting, setSetting } from '../config/settings'
import { engineDescriptor } from './engines'

export function engineEnabled(engine: DashboardEngineId): boolean {
  const raw = getSetting('engineEnablement')
  if (raw) {
    try {
      const value = JSON.parse(raw)?.[engine]
      if (typeof value === 'boolean') return value
    } catch {
      /* Invalid stored preference uses the registry default. */
    }
  }
  return engineDescriptor(engine).runnable
}

// Serialize read/modify/write so two cards saved together cannot lose a change.
let writes = Promise.resolve()
export function setEngineEnabled(engine: DashboardEngineId, enabled: boolean): Promise<void> {
  const write = writes.then(async () => {
    const values = Object.fromEntries((await import('./engines')).ADMIN_ENGINES.map((e) => [e.id, engineEnabled(e.id)]))
    values[engine] = enabled
    await setSetting('engineEnablement', JSON.stringify(values))
  })
  writes = write.catch(() => undefined)
  return write
}
