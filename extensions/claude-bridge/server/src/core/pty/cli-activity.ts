// What a chat's pages are told about its CLI: whether it takes messages with a
// receipt, works, waits for an answer or is ready for the next prompt.
import type { PtySession } from '../types/pty'
import { ChatReadiness } from './chat-readiness'
import type { CliState } from './cli-state'
import type { CliSubmissions } from './cli-submissions'
import { inputActivity } from './input-activity'
import { receiptWindow } from './receipt-window'
import { maintenanceLine, setSessionPromptReady } from './session-input-coordinator'
import { sendToClient } from './session-io'
import { sessionPolicyChanged } from './session-use'

export class CliActivity {
  private readonly readiness = new ChatReadiness()

  constructor(
    private readonly session: PtySession,
    private readonly state: CliState,
    /** `mod`: the CLI was started with Bridge's mod; `queue`: Bridge's own queue takes every message. */
    private readonly delivery: { mod: boolean; queue: boolean },
  ) {}

  /** `answering`: the CLI writes the answer to a side question in the panel that is open. */
  publish(submissions: CliSubmissions | undefined, answering = false): void {
    const { session, state, delivery } = this
    inputActivity(session)
    sessionPolicyChanged(session.id)
    const { hasMod } = state
    sendToClient(session.ws, {
      type: 'session:submission',
      sessionId: session.id,
      id: '',
      capable: (delivery.mod ? hasMod : !!submissions) && (submissions?.capable ?? true),
      receiptWindow: receiptWindow(session),
    })
    if (!hasMod && state.osc === undefined) return
    const [screen, turnOpen, startRefused] = [state.screen?.kind, state.modTurnWorking(), state.startRefused]
    const facts = { turnOpen, terminal: state.osc, screen, hasMod, startRefused }
    const { waiting, isWorking, promptReady } = this.readiness.read(session.id, facts)
    setSessionPromptReady(session, promptReady)
    sendToClient(session.ws, {
      type: 'session:activity',
      sessionId: session.id,
      hookDriven: true,
      isWorking: isWorking && !maintenanceLine(session, turnOpen),
      waiting: waiting && !answering,
      // The chat queue accepts the first message while the terminal guard still waits for a composer.
      promptReady: promptReady || (delivery.queue && screen === 'busy' && state.pristinePrompt()),
      rawTitle: '',
      cliMod: hasMod,
    })
  }
}
