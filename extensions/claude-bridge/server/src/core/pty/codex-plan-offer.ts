// Plan mode of a ChatGPT chat, and the approval of its plan (plan-approval.ts,
// one card for every engine). codex ends a Plan-mode turn with its `plan` item
// and its own TUI then asks "Implement this plan?". Bridge asks it on the
// common plan card: approval leaves Plan and sends codex's own implementation
// message; a rejection stays in Plan; a message, a command or Stop sent
// instead withdraws it.
import { workspacePermission } from '@kamin/bridge-contracts/permission-policy'
import type { CodexAgentSession } from '../codex/codex-session'
import type { CollaborationMode } from '../codex/collaboration-modes'
import type { PtySession } from '../types/pty'
import { saveCodexChoice, choiceUnavailable } from './codex-bindings'
import { askPlanApproval } from './plan-approval'
import { sendToClient } from './session-io'

/** What codex's own TUI sends in Default mode when its plan is approved
 *  (codex-rs tui chatwidget/plan_implementation.rs). */
const PLAN_IMPLEMENTATION_MESSAGE = 'Implement the plan.'

/** A mode the server lacks and an unreadable preference require different advice. */
export function chooseCollaboration(session: PtySession, agent: CodexAgentSession, mode: CollaborationMode) {
  const outcome = saveCodexChoice(session, { collaborationMode: mode }, () => agent.chooseCollaboration(mode))
  if (outcome !== true) return outcome
  sendToClient(session.ws, {
    type: 'session:codex-collaboration',
    sessionId: session.id,
    codexCollaboration: agent.collaboration,
  })
  return true
}

export class CodexPlanOffer {
  private proposed: { turnId: string; text: string } | undefined
  private ask: AbortController | undefined
  private closed = false

  constructor(
    private readonly session: PtySession,
    private readonly agent: () => CodexAgentSession,
    private readonly chat: { say(text: string, level: 'warning'): void; submit(text: string): void },
  ) {}

  propose(turnId: string, text: string): void {
    this.proposed = { turnId, text }
  }

  turnEnded(turnId: string, status: 'completed' | 'interrupted' | 'failed'): void {
    const plan = this.proposed
    this.proposed = undefined
    // A message sent during the turn was steered into it, so the plan already
    // answers it; one sent after the card appears withdraws it (submit).
    if (!plan || plan.turnId !== turnId || status !== 'completed') return
    if (this.agent().collaboration.selected !== 'plan') return
    this.withdraw()
    const ask = new AbortController()
    this.ask = ask
    askPlanApproval(this.session, plan.text, ask.signal).then(
      (answer) => {
        if (this.ask === ask) this.ask = undefined
        if (answer.action === 'accept' && !this.closed) this.implement(answer.content?.workspacePermission)
      },
      () => {
        if (this.ask === ask) this.ask = undefined
      },
    )
  }

  /** A plan card still on screen is withdrawn (its question no longer stands). */
  withdraw(): void {
    this.ask?.abort(new Error('plan withdrawn'))
    this.ask = undefined
  }

  dispose(): void {
    this.closed = true
    this.withdraw()
  }

  private implement(previous: unknown): void {
    const agent = this.agent()
    const selected = chooseCollaboration(this.session, agent, 'default')
    if (selected === false) return this.chat.say(choiceUnavailable, 'warning')
    if (selected === true) {
      // The implementation turn starts before the client's next mode sync.
      const permission = workspacePermission(previous)
      if (permission) agent.setWorkspacePermission(permission)
      this.chat.submit(PLAN_IMPLEMENTATION_MESSAGE)
    } else
      this.chat.say(
        'The plan was approved, but this ChatGPT server offers no Default mode to implement it in.',
        'warning',
      )
  }
}
