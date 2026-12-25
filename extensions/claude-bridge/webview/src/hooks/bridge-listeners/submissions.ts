import { installRefusalRestores } from '../../lib/refusal-restores'
import { receiveSubmission, shouldToastDelivery, shouldToastNotice, submissions } from '../../signals/submissions'
import { type TabInfo } from '@kamin/bridge-contracts/types'
import { tabs } from '../../signals/tabs'
import { showToast } from '../../signals/toasts'
import { isSaidInOpenChat } from '../../signals/submission-notices'
import { isClosedTab } from '../../signals/tab-connection-reconcile'
import type { ListenerPage } from './page'

/** What became of the messages this chat sent. */
export function listenToSubmissions({ bridge, role }: ListenerPage): () => void {
  let disposed = false
  // The chat's composer takes back refused drafts, also those refused while
  // this view was reloading (claimed once the tabs are known).
  const refusalRestores = role === 'chat' ? installRefusalRestores(bridge) : undefined

  if (refusalRestores)
    bridge.listTabs().then(
      (list) => { if (!disposed) refusalRestores.claimPending(list.map((tab) => tab.id)) },
      () => {},
    )

  const unsubRestoresOnTabs = refusalRestores
    ? bridge.onTabListChanged((list: TabInfo[]) => refusalRestores.claimPending(list.map((tab) => tab.id)))
    : () => {}

  const unsubSubmission = bridge.onSubmission((tabId, data) => {
    if (isClosedTab(tabId)) return
    if (data.rejected && !tabs.peek().some(tab => tab.id === tabId)) return
    const shown = data.id ? submissions.peek().get(tabId)?.find(item => item.id === data.id) : undefined
    receiveSubmission(tabId, data)
    if (shouldToastDelivery(data, shown) && !isSaidInOpenChat(tabId, data.warning ?? '')) showToast({ type: 'info', title: 'Message delivery', message: data.warning })
    if (shouldToastNotice(data, shown)) showToast({ type: 'info', title: 'Command', message: data.notice })
  })

  return () => {
    disposed = true
    refusalRestores?.dispose()
    unsubRestoresOnTabs()
    unsubSubmission()
  }
}
