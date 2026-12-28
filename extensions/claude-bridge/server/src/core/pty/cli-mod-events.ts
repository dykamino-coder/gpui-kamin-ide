// The reports of the Claude mod, applied to the chat it runs in.
import { lifecycleLog } from '../logging/lifecycle'
import type { PtySession } from '../types/pty'
import type { CliModLink } from './cli-mod-link'
import type { CliModTransport } from './cli-mod-transport'
import type { CliState } from './cli-state'
import type { CliSubmissions } from './cli-submissions'

interface ModChat {
  state: CliState
  link: CliModLink
  submissions: CliSubmissions
  /** A replaced PTY can exit after its successor has taken over the same socket. */
  ownsTerminal(): boolean
  /** What the chat shows about its CLI is out of date. */
  publish(): void
  onCapabilitiesChanged?: () => void
}

export function bindModEvents(
  session: PtySession,
  mod: CliModTransport,
  { state, link, submissions, ownsTerminal, publish, onCapabilitiesChanged }: ModChat,
): void {
  mod.onInputState = (input) => {
    if (!ownsTerminal() || !state.composerReported(input)) return
    submissions.waiting(input === 'ready' ? undefined : mod.promptWait?.(0))
    publish()
  }
  mod.onTurn = (turnId, submissionId) => {
    if (!ownsTerminal()) return
    link.contact()
    if (state.turnReported(turnId, onCapabilitiesChanged)) publish()
    submissions.halt.turn(turnId, submissionId)
  }
  mod.onUnavailable = (since) => {
    if (!ownsTerminal()) return
    state.modLost(onCapabilitiesChanged)
    publish()
    link.lost(since)
  }
  mod.onUncertain = (submissionId, rejected) => {
    if (!ownsTerminal()) return
    // The message's own row says so in the chat.
    submissions.uncertain(submissionId, rejected)
    lifecycleLog(rejected ? 'cli_mod_turned_away' : 'cli_mod_unconfirmed', { sessionId: session.id })
  }
}
