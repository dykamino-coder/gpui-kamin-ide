import type { PersistedTabState } from '@kamin/bridge-contracts/types'
import { ghostPinnedTabs, pinnedTabs, tabOrder, tabs, topTabsOrder } from '../signals/tabs'
import { applyRestoredState, failTabsRestore, flushTabsState } from './tabs-persist'
import { savedTabsUnread } from './tabs-read'
import { ownErrors } from './own-errors'

interface ConfigBridge {
  getConfig: () => Promise<any>
  setConfig: (config: any) => Promise<void>
  restoreTabsState: () => Promise<PersistedTabState[]>
}

/** `bridge.setConfig` that also moves the pins and the order when the token
 *  changes: the host keeps a list per token, so the one of the account left is
 *  written before the change and the one of the account entered is read after.
 *  Rejects when the settings were not saved, for the caller to show; nothing has
 *  moved then. */
export async function setConfigAndHandleTokenChange(bridge: ConfigBridge, next: any): Promise<void> {
  let prevToken = ''
  try {
    prevToken = (await bridge.getConfig())?.token || ''
  } catch { /* nothing to move */ }
  const moves = !!prevToken && !!next?.token && prevToken !== next.token
  if (moves) await flushTabsState()
  await ownErrors(bridge).setConfig(next)
  if (!moves) return
  // Nothing of the previous account's pins and order stays on screen.
  savedTabsUnread()
  pinnedTabs.value = new Set()
  tabOrder.value = new Map()
  topTabsOrder.value = []
  ghostPinnedTabs.value = []
  tabs.value = tabs.value.map(t => ({ ...t, pinned: false }))
  try {
    applyRestoredState(await ownErrors(bridge).restoreTabsState())
  } catch (error) {
    failTabsRestore(error instanceof Error ? error.message : String(error))
  }
}
