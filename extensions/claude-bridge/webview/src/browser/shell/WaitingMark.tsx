import type { TabInfo } from '@kamin/bridge-contracts/types'

/** The chat waits for the person: one mark in the session list and on its tab. */
export function WaitingMark({ tab }: { tab: Pick<TabInfo, 'asks'> }) {
  return tab.asks ? <i class="ws-status asks" role="img" aria-label="Waiting for you" title="Waiting for you" /> : null
}
