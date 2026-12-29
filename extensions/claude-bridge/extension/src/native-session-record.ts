// A KaminIDE session as the chat it reopens (the IDE keeps the open set).
import * as kaminide from 'kaminide'
import type { KaminSession } from 'kaminide'
import { sessionChoice, type SessionRecord } from '@kamin/bridge-client/host'
import { readBridgeMeta } from './agent-session'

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
