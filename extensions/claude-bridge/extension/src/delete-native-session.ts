import * as kaminide from 'kaminide'
import type { BridgeHost } from './bridge-host'
import { readBridgeMeta } from './agent-session'
import { deleteConversationWithTabs } from '@kamin/bridge-host/main/conversation-delete'

/** Explicit user-confirmed deletion of a KaminIDE session: deletes the
 *  conversation on the Bridge server FIRST, by the client's token and with
 *  no need for a connected chat; only once the server confirms does it drop
 *  the local saved entry and session. An id naming no session is refused.
 *  The CLI session ends first: the server deletes only a
 *  conversation no CLI runs, and waits for the one this close ends.
 *  Snapshot diffs (`onSessionsChanged` `e.removed`) never delete server data. */
export async function deleteNativeSession(host: BridgeHost, kaminSessionId: string, tabId: string | undefined,
  forgetTab: (id: string) => void): Promise<{ ok: boolean; error?: string }> {
  const tm = host.getTabManager()
  const currentSession = () => kaminide.sessions.all.find((x) => x.id === kaminSessionId)
  const s = currentSession()
  const tab = tabId ? tm.getTab(tabId) : undefined
  if (!s && !tab) return { ok: false, error: 'This conversation no longer exists.' }
  const conversationId = readBridgeMeta(s?.metadata)?.conversationId ?? tab?.conversationId
  if (conversationId && tab?.conversationId && tab.conversationId !== conversationId)
    return { ok: false, error: 'The active conversation changed. Please try again.' }
  if (conversationId) {
    let result: { ok: boolean; error?: string }
    try {
      result = await deleteConversationWithTabs(host.getConfigStore().get(), conversationId, tm, tabId)
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'The conversation was not deleted.' }
    }
    if (!result.ok) return { ok: false, error: result.error ?? 'The conversation was not deleted.' }
    host.getConfigStore().removeSavedSession(conversationId)
    // The session can acquire another conversation while DELETE is in flight.
    const currentId = readBridgeMeta(currentSession()?.metadata)?.conversationId
    if ((currentId && currentId !== conversationId) || (tabId && tm.getTab(tabId))) return { ok: true }
  } else if (tabId && tab) tm.closeTab(tabId)
  if (tabId && !tm.getTab(tabId)) forgetTab(tabId)
  kaminide.sessions.deleteSession(kaminSessionId)
  return { ok: true }
}
