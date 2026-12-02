// Permission modes of an engine whose driver takes the chat's mode as a launch
// setting (PtySession.permissionModes, SessionConfig.permissionMode): the chat
// sees the driver's modes and the one it runs; a change restarts the engine on
// its conversation with the new mode. The client protocol is the one of Claude's
// mode selector (session:claude-permissions / session:change-claude-permission-mode).
import type { PtySession } from './types'
import { sendToClient } from './session-io'
import { getSessionInputSnapshot } from './session-input-coordinator'
import { sessionCliControl } from './session-cli-control'
import { hibernationBlocker } from './session-hibernation'
import { isClaudeMode, retainClaudeMode } from './claude-permissions'

/** The mode a chat of such an engine runs: its pick, else the engine's default. */
export function selectedEngineMode(session: PtySession): string {
  return session.launchConfig?.permissionMode ?? 'default'
}

export function publishEngineModes(session: PtySession, modes: readonly string[], reason?: string): void {
  sendToClient(session.ws, {
    type: 'session:claude-permissions',
    sessionId: session.id,
    available: [...modes],
    selected: selectedEngineMode(session),
    requested: session.launchConfig?.permissionMode,
    reason,
  })
}

/** Why the mode cannot change now; undefined: the engine may restart with it. */
export function engineModeChangeBlocker(session: PtySession, mode: string): string | undefined {
  if (!session.permissionModes?.includes(mode)) return 'This engine has no such permission mode.'
  const input = getSessionInputSnapshot(session)
  if (
    hibernationBlocker(session, Date.now(), 0) ||
    sessionCliControl(session)?.liveWork() ||
    !input.promptReady ||
    input.rawInputDirty ||
    input.activeKind ||
    input.queuedSubmissions ||
    input.pendingMaintenance.length
  )
    return 'The chat must be idle at an empty prompt to change its permission mode.'
}

/** Keeps the pick for a later cold resume of the same conversation (the store
 *  of Claude's picks, keyed by conversation); a chat without a conversation yet
 *  keeps it for its own restarts only. */
export function retainEngineMode(session: PtySession, mode: string): void {
  if (!isClaudeMode(mode) || !session.cliConversationId) return
  retainClaudeMode(session, mode)
}
