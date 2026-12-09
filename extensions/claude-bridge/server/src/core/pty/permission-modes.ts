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
import { retainModeSelection } from './permission-selections'
import { notePlanMode } from './plan-approval'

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

/** A driver's native report changes both the tool policy and the displayed
 * mode. Sending keys, or requesting a mode, is never such a report. */
export function observeEngineMode(session: PtySession, mode: string): void {
  // A buffered report from the retiring process cannot change the mode chosen
  // for its successor. The native process owns observations only while live.
  if (session.state !== 'running' || session.hibernating || session.isRestarting || session.teardown) return
  if (!session.launchConfig || !session.permissionModes?.includes(mode) || selectedEngineMode(session) === mode) return
  const previous = selectedEngineMode(session)
  session.launchConfig.permissionMode = mode
  notePlanMode(session, previous, mode)
  publishEngineModes(session, session.permissionModes)
  retainEngineMode(session, mode)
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
 *  of mode picks, keyed by conversation). A chat without a conversation yet
 *  keeps it in its launch config; its driver saves it once the engine names
 *  the conversation (antigravity-launch.ts adopt). */
export function retainEngineMode(session: PtySession, mode: string): void {
  if (!session.permissionModes?.includes(mode) || !session.cliConversationId) return
  const id = session.conversation?.id ?? session.cliConversationId
  retainModeSelection(session.tokenId, id, mode, [session.settingsDir, session.cliConversationId])
}
