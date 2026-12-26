// Every delete action of KaminIDE goes through here: the tabs of the
// conversation end first, the server deletes by the client's API token
// (@kamin/bridge-client's deleteConversationOnServer, with or without an open
// chat), and the tabs close only once the server confirmed.

import { deleteConversationOnServer, type DeletionConnection, type DeletionResult, type DeletionServer } from '@kamin/bridge-client/host'

export interface ConversationTabs {
  listTabs(): { id: string }[]
  getTab(tabId: string): { conversationId?: string | null } | undefined
  disconnectTab(tabId: string, reason: 'delete'): void
  closeTab(tabId: string): void
  getFirstConnection(): DeletionConnection | null | undefined
  onConversationDeleted?: ((conversationId: string) => void) | null
}

/** End the CLI before DELETE, but keep the transcript, draft and retry action
 *  until the server confirms. Never close a replacement tab after the await. */
export async function deleteConversationWithTabs(
  server: DeletionServer,
  conversationId: string,
  tabs: ConversationTabs | null,
  ownerId?: string,
): Promise<DeletionResult> {
  if (!conversationId) return { ok: false, error: 'Missing conversation id.' }
  if (!tabs || !server.token || !server.serverUrl) return deleteConversationOnServer(server, conversationId)
  const targets = new Map<string, { conversationId?: string | null }>()
  for (const { id } of tabs.listTabs()) {
    const tab = tabs.getTab(id)
    if (tab && (tab.conversationId === conversationId || id === ownerId)) targets.set(id, tab)
  }
  for (const id of targets.keys()) tabs.disconnectTab(id, 'delete')
  const result = await deleteConversationOnServer(server, conversationId, () => tabs.getFirstConnection() ?? null)
  if (result.ok) {
    for (const [id, tab] of targets) {
      if (tabs.getTab(id) === tab && (!tab.conversationId || tab.conversationId === conversationId)) tabs.closeTab(id)
    }
    tabs.onConversationDeleted?.(conversationId)
  }
  return result
}
