import type { DashboardEngineId } from '@kamin/bridge-contracts/dashboard-engines'
import { getSetting, setSetting } from '../config/settings'
import { ADMIN_ENGINES, engineDescriptor } from './engines'

function preferences(): Partial<Record<DashboardEngineId, boolean>> {
  const raw = getSetting('engineEnablement')
  if (raw) {
    try {
      const value: unknown = JSON.parse(raw)
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        return Object.fromEntries(Object.entries(value).filter(([, enabled]) => typeof enabled === 'boolean'))
      }
    } catch {
      /* Invalid stored preference uses the registry default. */
    }
  }
  return {}
}

/** Before an administrator chooses: runnable engines, except one awaiting live verification. */
function enabledByDefault(engine: DashboardEngineId): boolean {
  const descriptor = engineDescriptor(engine)
  return descriptor.runnable && descriptor.defaultEnabled !== false
}

export function engineEnabled(engine: DashboardEngineId): boolean {
  return preferences()[engine] ?? enabledByDefault(engine)
}

export class LastEnabledEngineError extends Error {
  constructor(engine: DashboardEngineId) {
    super(`Cannot disable ${engineDescriptor(engine).displayName}: at least one runnable engine must remain enabled.`)
    this.name = 'LastEnabledEngineError'
  }
}

export class EngineDisabledError extends Error {
  constructor(engine: DashboardEngineId) {
    const name = engineDescriptor(engine).displayName
    super(
      `${name} is disabled by the administrator. Ask an administrator to enable ${name} and retry. Your chat is saved.`,
    )
    this.name = 'EngineDisabledError'
  }
}

// Serialize read/modify/write so two cards saved together cannot lose a change.
let writes = Promise.resolve()
export function setEngineEnabled(engine: DashboardEngineId, enabled: boolean): Promise<void> {
  const write = writes.then(async () => {
    const values = preferences()
    values[engine] = enabled
    if (!ADMIN_ENGINES.some((e) => e.runnable && (values[e.id] ?? enabledByDefault(e.id)))) {
      throw new LastEnabledEngineError(engine)
    }
    await setSetting('engineEnablement', JSON.stringify(values))
  })
  writes = write.catch(() => undefined)
  return write
}
