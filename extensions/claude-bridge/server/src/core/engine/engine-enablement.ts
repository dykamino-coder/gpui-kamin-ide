import type { DashboardEngineId } from '@kamin/bridge-contracts/dashboard-engines'
import { getSetting, primeSettingsCache, setSetting } from '../config/settings'
import { ADMIN_ENGINES, engineDescriptor } from './engines'

import { decodeSetting } from '../utils/json-store'
import { isRecord } from '@kamin/bridge-contracts/is-record'

function preferences() {
  const raw = getSetting('engineEnablement')
  const value = raw === null ? {} : decodeSetting(raw)
  const values: Partial<Record<DashboardEngineId, boolean>> = isRecord(value)
    ? Object.fromEntries(Object.entries(value).filter(([, enabled]) => typeof enabled === 'boolean'))
    : {}
  const damaged = raw !== null && (!isRecord(value) || Object.keys(values).length !== Object.keys(value).length)
  return { values, damaged: damaged ? raw : undefined }
}

/** Before an administrator chooses: runnable engines, except one awaiting live verification. */
function enabledByDefault(engine: DashboardEngineId): boolean {
  const descriptor = engineDescriptor(engine)
  return descriptor.runnable && descriptor.defaultEnabled !== false
}

export function engineEnabled(engine: DashboardEngineId): boolean {
  return preferences().values[engine] ?? enabledByDefault(engine)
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
    await primeSettingsCache()
    const { values, damaged } = preferences()
    values[engine] = enabled
    if (!ADMIN_ENGINES.some((e) => e.runnable && (values[e.id] ?? enabledByDefault(e.id)))) {
      throw new LastEnabledEngineError(engine)
    }
    await setSetting('engineEnablement', JSON.stringify(values), damaged)
  })
  writes = write.catch(() => undefined)
  return write
}
