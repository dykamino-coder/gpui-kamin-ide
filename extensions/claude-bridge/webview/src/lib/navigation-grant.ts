import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import type { NavigationPanel } from '@kamin/bridge-submissions/navigation'
import { submissions } from '../signals/submissions'
import { sendMessageToTab } from './send-message'

/** Only the receipt of this explicit request authorizes a draft mutation.
 * Replayed offers and grants belonging to other windows never trigger writes. */
export function claimNavigationDraft(bridge: KaminBridgeApi, tabId: string, requestId: string): Promise<NavigationPanel['restoreGrant']> {
  const key = `bridge-navigation-owner:${requestId}`
  const owner = sessionStorage.getItem(key) ?? crypto.randomUUID()
  sessionStorage.setItem(key, owner)
  const id = sendMessageToTab(bridge, tabId, `/rewind claim ${requestId} ${owner}`)
  return new Promise((resolve, reject) => {
    let stop: (() => void) | undefined
    const timer = setTimeout(() => { stop?.(); reject(new Error('Restoration authorization timed out')) }, 30_000)
    stop = submissions.subscribe((byTab) => {
      const receipt = byTab.get(tabId)?.find((item) => item.id === id)
      if (!receipt?.navigation && !receipt?.rejected) return
      clearTimeout(timer)
      queueMicrotask(() => stop?.())
      resolve(receipt.navigation?.restoreGrant)
    })
  })
}
