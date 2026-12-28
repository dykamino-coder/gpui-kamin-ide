// A chat's entry in the history: what the list shows, and the permission the
// chat runs with, so opening it again never falls back to another one.
import { isDeepStrictEqual } from 'node:util'
import type { TabCreation } from '@kamin/bridge-client/host'
import type { SavedSession } from '../../shared/types'
import type { Tab } from '../tabs/tab'
import type { ConfigStore } from './store'

/** The entry of the chat `conversationId` as its tab knows it now. */
export function savedChat(tab: Tab, conversationId: string, label = tab.sessionTitle || tab.label): SavedSession {
  return {
    conversationId, cwd: tab.config.cwd || '', label, folderName: tab.folderName,
    engine: tab.connection.getEngine(), model: tab.model || '', lastActivity: new Date().toISOString(),
    permissionSelection: tab.connection.getPermissionSelection(),
  }
}

type History = Pick<ConfigStore, 'getSavedSessions' | 'addSavedSession'>
const entryOf = (history: History, conversationId: string | undefined) =>
  history.getSavedSessions().find((entry) => entry.conversationId === conversationId)

/** An open chat is in the history, so closing it never loses it. Clients up to
 *  1.1.9 dropped all but the last 50, those of the open tabs too (INC-2026-0354). */
export function rememberOpened(history: History, tab: Tab): void {
  if (tab.conversationId && !entryOf(history, tab.conversationId))
    history.addSavedSession({ ...savedChat(tab, tab.conversationId), lastActivity: tab.createdAt })
}

/** Files a permission chosen in the chat; a chat without an entry gets it with its first one. */
export function rememberPermission(history: History, tab: Tab | undefined): void {
  if (!tab || tab.connection.isIdentityHeld()) return
  const entry = entryOf(history, tab.conversationId)
  const permissionSelection = tab.connection.getPermissionSelection()
  if (entry && !isDeepStrictEqual(entry.permissionSelection, permissionSelection))
    history.addSavedSession({ ...entry, permissionSelection })
}

/** What a chat opened from the history starts with: its label and its
 *  permission. An entry without one (saved by an older client) leaves it to
 *  the mode the chat's engine reports. */
export function savedOpening(history: History, conversationId: string):
  { label: string | undefined; permission: Pick<TabCreation, 'workspacePermission' | 'permissionSelection'> } {
  const entry = entryOf(history, conversationId)
  const selection = entry?.permissionSelection
  return { label: entry?.label, permission: selection ? { workspacePermission: selection.workspace, permissionSelection: selection } : {} }
}