// What a chat tells the person who is not looking at it: it waits for them, or
// it is done. A chat on the screen says both itself, so it needs no notice.
import { PLAN_TOOL } from '@kamin/bridge-contracts/plan-approval'
import { closeToastsMatching, spawnToast } from './main/notifications/toast-window'
import type { TabManager } from './main/tab-manager'

/** `pageVisible`: a chat page is on the screen (it may be behind another panel)
 *  and takes what it is sent. Such a page draws the cards of the active chat at
 *  once, also while the history of that chat is still on its way. */
export function chatNotices(tabs: Pick<TabManager, 'hooks' | 'getActiveTabId' | 'getTab'>, pageVisible: () => boolean) {
  const onScreen = (tabId: string) => tabs.getActiveTabId() === tabId && pageVisible()
  const nameOf = (tabId: string, otherwise = 'Session') => {
    const tab = tabs.getTab(tabId)
    return tab?.sessionTitle || tab?.label || otherwise
  }

  tabs.hooks.onElicitationRequest = (tabId, { requestId, toolName, message }) => {
    if (onScreen(tabId)) return
    const [title, text] = toolName === PLAN_TOOL
      ? ['A plan is waiting for your decision', `Tab «${nameOf(tabId)}»`]
      : ['A chat is waiting for your answer', message || `Tab «${nameOf(tabId)}»`]
    spawnToast({ kind: 'question', tabId, requestId, title, message: text.slice(0, 240), sticky: true })
  }
  tabs.hooks.onElicitationResolved = (tabId, requestId) =>
    closeToastsMatching((shown) => shown.kind === 'question' && shown.requestId === requestId && shown.tabId === tabId)
  tabs.hooks.onSessionIdle = (tabId, rawTitle) => {
    if (onScreen(tabId)) return
    spawnToast({ kind: 'finished', tabId, title: 'Session finished', message: `Tab «${nameOf(tabId, rawTitle)}» is ready.` })
  }

  return {
    /** The person may see another chat now: its question is in front of them. */
    seen: () => closeToastsMatching(({ kind, tabId }) => kind === 'question' && onScreen(tabId)),
  }
}
