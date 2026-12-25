import { copyMarketplace } from './clone'
import { knownMarketplaces, updateOwnMarketplaces } from './known-store'
import { redactUrlsInText } from './url-auth'

export interface AutoUpdateResult {
  ok: boolean
  error?: string
}

/** Whether Bridge updates the marketplace by itself. The choice needs an entry
 *  in Bridge's list, so a marketplace of another list is copied first. */
export async function setMarketplaceAutoUpdate(name: string, autoUpdate: boolean): Promise<AutoUpdateResult> {
  if (!Object.hasOwn(knownMarketplaces(), name)) return { ok: false, error: 'marketplace not found' }
  try {
    await copyMarketplace(name)
    updateOwnMarketplaces(known => {
      if (!known[name]) return false
      known[name].autoUpdate = autoUpdate
    })
    return { ok: true }
  } catch (error) {
    return { ok: false, error: redactUrlsInText(error instanceof Error ? error.message : String(error)) }
  }
}
