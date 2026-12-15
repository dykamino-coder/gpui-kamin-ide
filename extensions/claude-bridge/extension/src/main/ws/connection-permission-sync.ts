import { canChooseCollaboration } from '@kamin/bridge-contracts/collaboration'
import type { ChatPermissionPolicy } from '@kamin/bridge-contracts/permission-policy'
import type { ClientMessage } from '../../shared/mcp-protocol'
import type { TabInfo } from '../../shared/types'

export function changeCodexCollaboration(
  mode: string,
  sessionId: string,
  activeSessionId: string | null | undefined,
  collaboration: TabInfo['codexCollaboration'],
  send: (message: ClientMessage) => void,
): void {
  // Only an engine with collaboration modes published them for this session.
  if (sessionId && sessionId === activeSessionId && canChooseCollaboration(collaboration, mode)) {
    send({ type: 'session:codex-collaboration', mode, sessionId })
  }
}

/** Send a choice made during create/resume before queued input is released. */
export function syncWorkspacePermission(
  sessionId: string | null | undefined,
  mode: ChatPermissionPolicy,
  send: (message: ClientMessage) => void,
): void {
  if (sessionId) send({ type: 'session:workspace-permission', sessionId, mode })
}
