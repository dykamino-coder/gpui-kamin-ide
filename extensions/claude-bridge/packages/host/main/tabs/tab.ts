import type { AgentEngine, ConnectionConfig, TabInfo } from '../../shared/types'
import { workspaceScope } from '../../workspace-credentials'
import type { ConnectionManager } from '../ws/kaminide-tab'

type Projection = { chatKey: string; continuedFrom?: string[] }
export const chatReaders = new WeakMap<object, (id: string) => Projection | undefined>()

export interface Tab {
  id: string
  config: ConnectionConfig
  connection: ConnectionManager
  label: string // "#1", "#2", etc.
  folderName: string // basename(cwd) for sidebar grouping
  createdAt: string // ISO timestamp
  engine?: AgentEngine
  effort?: string // current effort level
  model?: string // current model
  sessionTitle?: string // auto-generated topic from CLI ("Fix auth bug")
  conversationId?: string // CLI conversation UUID (for resume)
  restoredKey?: string
  predecessor?: string
  chatRecord?: () => Projection | undefined
  settingsDir?: string // server-side settings directory path
  /** Why the tab has no connection of its own yet. `dormant`: restored, it must
   *  not attach to a server session until the user acts. `syncing`: its start
   *  owns the first connect while the workspace upload is scheduled. */
  waits?: 'dormant' | 'syncing' | 'manual'
  /** A card of the chat waits for the person, who does not see it. */
  asks?: boolean
  folderLost?: TabInfo['folderLost']
}

const accounts = new WeakMap<ConnectionConfig, string>()
function accountOf(config: ConnectionConfig): string {
  let digest = accounts.get(config)
  if (!digest) accounts.set(config, digest = workspaceScope('account', config.serverUrl ?? '', config.token ?? '').slice(0, 16))
  return digest
}

/** What the views are told of a tab. */
export function tabInfo(tab: Tab): TabInfo {
  // One atomic read: status/sessionId/retry metadata must describe the same
  // connection revision or a list snapshot can manufacture a hybrid state.
  const connection = tab.connection.getState()
  const next = tab.connection.goesTo?.()
  return {
    id: tab.id,
    cwd: tab.config.cwd ?? '',
    label: tab.label,
    folderName: tab.folderName,
    folderLost: tab.folderLost,
    createdAt: tab.createdAt,
    status: connection.status,
    connectionAuthority: connection.authority,
    account: accountOf(tab.config),
    connectionAuthorityGeneration: connection.authorityGeneration,
    connectionAuthoritySequence: connection.authoritySequence,
    connectionRevision: connection.revision,
    inputBytes: connection.inputBytes,
    error: connection.error,
    resumeNotFound: connection.resumeNotFound,
    nextRetryAt: connection.nextRetryAt,
    retryAttempt: connection.retryAttempt,
    refusal: connection.refusal,
    engineRefusal: connection.engineRefusal,
    transportFailure: connection.transportFailure,
    workspaceSyncFailed: connection.workspaceSyncFailed,
    workspaceSyncWait: connection.workspaceSyncWait,
    effort: tab.effort,
    model: tab.model,
    manuallyDisconnected: tab.waits === 'manual' || undefined,
    dormant: tab.waits === 'dormant' || undefined,
    asks: tab.asks || undefined,
    engine: tab.connection.getEngine(),
    goesTo: next && { engine: next.engine, model: next.model ?? undefined },
    workspacePermission: tab.connection.getWorkspacePermission(),
    permissionSelection: tab.connection.getPermissionSelection(),
    permissionPending: tab.connection.permissionPending?.() || undefined,
    claudePermissions: tab.connection.claudePermissions,
    codexCollaboration: tab.connection.codexCollaboration,
    sessionTitle: tab.sessionTitle,
    conversationId: tab.conversationId,
    ...tab.chatRecord?.(),
    sessionId: connection.sessionId,
    settingsDir: tab.settingsDir,
  }
}
