import { computed } from '@preact/signals'
import { activeTabId, tabs } from './tabs'

export type Owners = readonly { id: string; conversationId?: string }[]

// Capture the owner before a fork, resume or clear can reuse the tab.
export function readingKey(tab: string, owners: Owners = tabs.peek()): string {
  const id = owners.find(t => t.id === tab)?.conversationId
  return id ? 'chat:' + id : tab
}

// An unconfirmed tab must stay a tab even if a chat is confirmed before
// the host receives the patch.
export const storageOwner = (owner: string) => owner.startsWith('chat:') ? owner : 'tab:' + owner

export const activeReadingKey = computed(() => {
  const tab = activeTabId.value
  return tab ? readingKey(tab, tabs.value) : tab
})
