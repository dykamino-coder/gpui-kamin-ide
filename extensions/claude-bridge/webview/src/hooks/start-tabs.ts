import { batch } from '@preact/signals'
import type { TabInfo } from '@kamin/bridge-contracts/types'
import { tabPromptReady } from '../signals/connection'
import { mergeInitialTabSnapshot, startReadiness } from '../signals/tab-connection-reconcile'
import { tabs } from '../signals/tabs'

/** The tabs a page starts with, and at once which of them have a turn under way. */
export function showStartTabs(list: TabInfo[], working: readonly string[] | undefined): void {
  const previous = tabs.peek()
  batch(() => {
    tabs.value = mergeInitialTabSnapshot(previous, list)
    tabPromptReady.value = startReadiness(tabPromptReady.peek(), tabs.value, previous, working)
  })
}
