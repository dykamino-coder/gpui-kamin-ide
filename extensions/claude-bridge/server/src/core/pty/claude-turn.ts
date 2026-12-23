// Claude CLI turn verbs shared by the session WebSocket and the engine-neutral
// ClaudeAgentSession. Extracted verbatim from session-ws.ts; behaviour is the
// same for both callers.
import type { PtySession } from '../types/pty'
import { sessionCliControl } from './session-cli-control'
import { interruptSessionToolCalls } from './mcp-foreground-calls'
import { armSwitchConfirm, isEffortLevel } from './live-switch'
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
  // Между ходами Stop возвращает ещё не отправленную очередь, не трогая PTY.
  if (
    control &&
    !control.busy() &&
    control.returnQueue(false, 'Not sent: stopped before the CLI prompt became ready. Retry or cancel this message.')
      .length
  )
    return
  if (!control?.interrupt()) {
    if (control?.justInterrupted?.()) return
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

/** Claude Code's driver (claude-launch.ts). A model or effort picked in the
 *  chat belongs to that chat only. Typed into the CLI, `/model <name>` and
 *  `/effort <level>` save the pick as the user's default for new sessions
 *  (`model` / `modelSettings` in user settings; code.claude.com/docs/en/model-config),
 *  so a pick from Bridge restarts the CLI at idle with `--model` / `--effort`,
 *  which apply to that session only. The user's own typed `/effort` is theirs
 *  and is applied as the CLI applied it. */
export async function changeClaudeSettings(
  session: PtySession,
  change: SettingsChange,
  _write: (text: string) => boolean,
): Promise<SettingsOutcome> {
  if ('model' in change) return { kind: 'restart', model: change.model, effort: session.effort }
  const level = change.effort
  if (!isEffortLevel(level)) return { kind: 'refused', reason: `Unsupported effort level: ${level.slice(0, 32)}` }
  if (!change.typed && level === session.effort) return { kind: 'applied' }
  if (!change.typed) return { kind: 'restart', model: session.model, effort: level }
  // Typed: the user's own `/effort` already went to the CLI with the message.
  // Armed at once: PTY output arrives on a later tick, so the cache-warning
  // dialog cannot slip past the responder.
  armSwitchConfirm(session, 'effort', level)
  session.effort = level
  noteEffortChanged(session)
  return { kind: 'applied' }
}
