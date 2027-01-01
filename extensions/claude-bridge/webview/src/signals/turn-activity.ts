import { computed } from '@preact/signals'
import { activeTabId, tabs } from './tabs'
import { tabHibernation, unconfirmedWork } from './ui'
import { lostLink } from './lost-link'

// The last activity frame outlives its transport. Keep it for reconnection,
// but never project a running fold or a live clock over a recovery notice.
export const canShowTurnActivity = computed(() => {
  const id = activeTabId.value
  const tab = tabs.value.find(item => item.id === id)
  return !!id && !lostLink.value && !unconfirmedWork.value.has(id) && (!tab || (tab.status === 'connected' && !tab.manuallyDisconnected &&
    !tab.dormant && !tab.resumeNotFound)) && tabHibernation.value.get(id) !== 'asleep'
})
