import { canChooseCollaboration } from './collaboration.js'
import type { ChatPermissionPolicy } from './permission-policy.js'
import type { PolicyMessage as ClientMessage } from './tab-ports.js'
import type { PermissionState as TabInfo } from './tab-types.js'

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
