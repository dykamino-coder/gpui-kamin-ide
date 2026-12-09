// Claude CLI turn verbs shared by the session WebSocket and the engine-neutral
// ClaudeAgentSession. Extracted verbatim from session-ws.ts; behaviour is the
// same for both callers.
import type { PtySession } from './types'
import { sessionCliControl } from './session-cli-control'
import { interruptSessionToolCalls } from './mcp-foreground-calls'
import { armSwitchConfirm, effortCommand, isEffortLevel, modelCommand } from './live-switch'
import { rememberModelSelection } from './model-selection'
import { noteEffortChanged } from './effort-note'
import type { SettingsChange, SettingsOutcome } from './engine-driver'

export type WriteInput = (sessionId: string, data: string) => boolean

/**
 * User pressed Stop. Ctrl+C alone only ends the CLI's NEXT turn — the upstream
 * SSE it already requested keeps flushing until the CLI drops the socket, so
 * the streamed message "arrives to completion" first. Abort the in-flight
 * upstream request directly so the stream stops NOW, then SIGINT the CLI to
 * end the turn.
 */
export function interruptClaudeTurn(
  sessionId: string,
  getSession: (sessionId: string) => PtySession | undefined,
  writeInput: WriteInput,
): void {
  const session = getSession(sessionId)
  const control = session && sessionCliControl(session)
  // No turn, but a CLI dialog holds the chat (Claude's /mcp, agy's panels):
  // it takes Escape, as from the console, for every engine with a CLI screen.
  if (control?.closeIdleDialog()) return
  if (!control?.interrupt()) {
    try {
      getSession(sessionId)?.streamingProxy?.interrupt()
    } catch {
      /* no proxy this session */
    }
    writeInput(sessionId, '\x03')
  }
  // Ending the turn does not reach the client host: stop the tool calls the
  // CLI was waiting on, after the CLI was told (INC-2026-0096).
  if (session) interruptSessionToolCalls(session)
}

/**
 * Hot model switch: `/model` into a live CLI that already has a conversation.
 * Returns false when the caller must fall back to a restart (no conversation
 * yet, restarting, or the PTY did not take the write — INC-2026-0053).
 */
export function switchClaudeModelInPlace(
  session: PtySession,
  sessionId: string,
  model: string,
  writeInput: WriteInput,
): boolean {
  if (!session.cliConversationId || session.isRestarting) return false
  if (!writeInput(sessionId, modelCommand(model))) return false
  // The Bridge-owned PreModelSwitch `allow` hook (session-settings.ts) skips
  // the CLI's cache-warning dialog; the responder is a safety net.
  armSwitchConfirm(session, 'model', undefined)
  session.model = model
  // A selection made before the first answer is recorded nowhere in JSONL:
  // without this a respawn would bring the previous model back.
  rememberModelSelection(session.cliConversationId, model)
  return true
}

/** Claude Code's driver (claude-launch.ts): both switch in place in a live
 *  CLI with a conversation — `/model`, `/effort`, a possible cache-warning
 *  dialog, and the model told a live effort change by a hidden note
 *  (effort-note.ts). An empty chat or a dead PTY restarts with the flags. */
export async function changeClaudeSettings(
  session: PtySession,
  change: SettingsChange,
  write: (text: string) => boolean,
): Promise<SettingsOutcome> {
  if ('model' in change) {
    if (switchClaudeModelInPlace(session, session.id, change.model, (_id, text) => write(text)))
      return { kind: 'applied' }
    return { kind: 'restart', model: change.model, effort: session.effort }
  }
  const level = change.effort
  if (!isEffortLevel(level)) return { kind: 'refused', reason: `Unsupported effort level: ${level.slice(0, 32)}` }
  // Typed: the user's own `/effort` already went to the CLI with the message.
  const live = change.typed || (!!session.cliConversationId && !session.isRestarting && write(effortCommand(level)))
  if (!live) return { kind: 'restart', model: session.model, effort: level }
  // Armed right after the write: PTY output arrives on a later tick, so the
  // dialog cannot slip past the responder.
  armSwitchConfirm(session, 'effort', level)
  session.effort = level
  noteEffortChanged(session)
  return { kind: 'applied' }
}
