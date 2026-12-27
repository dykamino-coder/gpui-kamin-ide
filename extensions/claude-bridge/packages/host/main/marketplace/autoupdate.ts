import { updateOwnMarketplaces } from './known-store'

export interface AutoUpdateResult {
  ok: boolean
  error?: string
}

/** Whether Bridge updates the marketplace by itself. */
export async function setMarketplaceAutoUpdate(name: string, autoUpdate: boolean): Promise<AutoUpdateResult> {
  let found = false
  try {
    await updateOwnMarketplaces(known => {
      const entry = Object.hasOwn(known, name) ? known[name] : undefined
      if (!entry) return false
      found = true
      entry.autoUpdate = autoUpdate
    })
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  return found ? { ok: true } : { ok: false, error: 'marketplace not found' }
}
