// A KaminIDE session as the chat it reopens (the IDE keeps the open set).
import * as kaminide from 'kaminide'
import type { KaminSession } from 'kaminide'
import type { TabManager } from '@kamin/bridge-host/main/tab-manager'
import { sessionChoice, type SessionRecord } from '@kamin/bridge-client/host'
import { readBridgeMeta } from './agent-session'

type Tab = ReturnType<TabManager['getTab']>

export function nativeSessionRecord(s: KaminSession): SessionRecord {
  const meta = readBridgeMeta(s.metadata)
  const projectFolder = kaminide.sessions.projects.find((p) => p.id === s.projectId)?.folderPath ?? undefined
  return {
    // The chat's own folder, as it was opened. The IDE files a chat opened in a
    // folder that is not one of its projects under the open project, and that
    // folder must not become the chat's on restore. An empty one is none.
    cwd: meta?.cwd || projectFolder,
    ...(meta?.conversationId ? { conversationId: meta.conversationId } : {}),
    ...(typeof s.metadata?.bridgeChatKey === 'string' ? { chatKey: s.metadata.bridgeChatKey } : {}),
    title: s.name,
    ...(meta?.engine ? { engine: meta.engine } : {}),
    ...sessionChoice({ model: s.metadata?.bridgeModel, effort: s.metadata?.bridgeEffort }),
    workspacePermission: s.metadata?.bridgeWorkspacePermission,
    permissionSelection: s.metadata?.bridgePermissionSelection,
  }
}

/** The key of the chat's record on this host, as its session keeps it. */
export function chatKeyOf(tab: Tab): { bridgeChatKey?: string } {
  const bridgeChatKey = tab?.chatRecord?.()?.chatKey
  return bridgeChatKey ? { bridgeChatKey } : {}
}

/** Kept as soon as the two are paired, before anything is written in the chat: one
 *  without a conversation has no other name. */
export function rememberChatKey(sessionId: string, tab: Tab): void {
  const metadata = chatKeyOf(tab)
  if (!metadata.bridgeChatKey) return
  const session = kaminide.sessions.all.find((s) => s.id === sessionId)
  if (session?.metadata?.bridgeChatKey !== metadata.bridgeChatKey)
    void kaminide.sessions.updateSession(sessionId, { metadata })
}
