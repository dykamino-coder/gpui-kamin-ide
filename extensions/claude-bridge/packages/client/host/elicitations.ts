// The questions (elicitations) a session asked its user. Only the session that
// asked a question takes its answer: a new session withdraws the old cards, a
// reattach keeps them (the server offers its open ones again). A plan is about
// the chat, not about the session: its card stays, and the approval goes to the
// chat as a message.
import { PLAN_TOOL } from '@kamin/bridge-contracts/plan-approval'
import type { ElicitationRequest } from '@kamin/bridge-contracts/types'

export type ElicitationAction = 'accept' | 'deny' | 'dismiss'

/** A card closed automatically because its connection or session went: no
 *  person answered it, and it takes no answer any more. */
export const CONNECTION_LOST = 'connection-lost'

interface Question {
  requestId: string
  toolName: string
  message: string
}

export interface ElicitationPort {
  /** Sends `elicitation:response`; false when no open socket took it. */
  send(frame: import('../session/client-frames.js').ElicitationResponseFrame): boolean
  /** A question arrived (the host shows its card and may notify). */
  asked(question: Question): void
  /** The question's card goes (answered here, or ended without an answer);
   *  `closed`: ended by the connection, the card shows it cancelled. */
  resolved(requestId: string, closed?: typeof CONNECTION_LOST): void
  /** Without it a plan goes with its session, as every other question. */
  plans?: PlanPort
}

export interface PlanPort {
  /** The chat the plans are about. */
  conversation(): string | null | undefined
  /** Leaves Plan (for `mode`, when the person picked one) and tells the chat that
   *  its plan is approved; false: the chat could not take the message now. */
  approve(plan: string, mode: unknown): boolean
  /** Draws the card of a plan that an earlier tab left open. */
  show(card: ElicitationRequest): void
  /** The approval did not reach the chat: the card opens again. */
  undelivered(requestId: string): void
}

export class TabElicitations {
  /** `chat`: where it was asked. `kept`: its session ended, the card stays. */
  private readonly pending = new Map<string, Question & { chat: string | null | undefined; kept?: true }>()
  // Keep answers until the server acknowledges them or lists the question as
  // closed. A successful socket send alone cannot prove server receipt.
  private readonly answers = new Map<string, { frame: Parameters<ElicitationPort['send']>[0]; sent: boolean }>()

  constructor(private readonly port: ElicitationPort) {}

  has(requestId: string): boolean {
    return this.pending.has(requestId)
  }

  asked(question: Question): boolean {
    if (this.answers.has(question.requestId)) return false
    // A new plan takes the place of one whose session ended.
    if (question.toolName === PLAN_TOOL) for (const [id, { kept }] of [...this.pending]) if (kept) this.settle(id)
    this.pending.set(question.requestId, { ...question, chat: this.port.plans?.conversation() })
    this.port.asked(question)
    return true
  }

  /** A plan of this chat that an earlier tab left open. */
  reopen(card: ElicitationRequest): void {
    const { requestId, toolName, message } = card
    this.pending.set(requestId, { requestId, toolName, message, chat: this.port.plans?.conversation(), kept: true })
    this.port.plans?.show(card)
  }

  /** The question ended without an answer from this chat: its card goes. */
  settle(requestId: string): void {
    const answer = this.answers.get(requestId)
    this.answers.delete(requestId)
    if (this.pending.delete(requestId) && !answer?.sent) this.port.resolved(requestId)
  }

  /** A new server session: the old session's questions can no longer be answered. */
  withdrawAll(): void {
    for (const [requestId, question] of [...this.pending]) {
      if (question.toolName !== PLAN_TOOL || !question.chat || question.chat !== this.port.plans?.conversation()) this.close(requestId)
      else this.keep(requestId, question)
    }
  }

  private keep(requestId: string, question: { kept?: true }): void {
    question.kept = true
    const answer = this.answers.get(requestId)?.frame
    this.answers.delete(requestId)
    if (answer) this.late(requestId, answer.action, answer.content)
  }

  private late(requestId: string, action: ElicitationAction, content?: Record<string, unknown>): void {
    const { plans } = this.port
    if (action === 'accept' && plans && !plans.approve(this.pending.get(requestId)!.message, content?.mode)) {
      plans.undelivered(requestId)
      return
    }
    this.pending.delete(requestId)
    this.port.resolved(requestId)
  }

  /** After a reattach: `open` are the questions the server still asks. Any
   *  other was ended while the socket was away and can no longer be answered. */
  reconcile(open: readonly string[]): void {
    const asked = new Set(open)
    for (const [requestId, { kept }] of [...this.pending]) {
      if (kept) continue
      if (!asked.has(requestId)) this.close(requestId)
      else this.deliver(requestId)
    }
  }

  /** Another client took the session over, and the server asks its questions
   *  there. An answer given here and not sent yet waits for the chat to come back. */
  taken(): void {
    for (const [requestId, { kept }] of [...this.pending]) if (!kept && !this.answers.has(requestId)) this.settle(requestId)
  }

  /** Ended by the connection, not answered: the card says so. */
  private close(requestId: string): void {
    const answer = this.answers.get(requestId)
    this.answers.delete(requestId)
    if (this.pending.delete(requestId) && !answer?.sent) this.port.resolved(requestId, CONNECTION_LOST)
  }

  /** Accept one answer locally, including while offline. Reattach retries only
   *  questions still open in the SAME server session, for every engine. */
  respond(requestId: string, action: ElicitationAction, content?: Record<string, unknown>): 'answered' | 'unknown' {
    const question = this.pending.get(requestId)
    if (!question || this.answers.has(requestId)) return 'unknown'
    if (question.kept) {
      this.late(requestId, action, content)
      return 'answered'
    }
    this.answers.set(requestId, { frame: { type: 'elicitation:response', requestId, action, ...(content ? { content } : {}) }, sent: false })
    this.deliver(requestId)
    return 'answered'
  }

  private deliver(requestId: string): void {
    const answer = this.answers.get(requestId)
    if (!answer) return
    try {
      if (!this.port.send(answer.frame)) return
    } catch {
      return
    }
    if (!answer.sent) this.port.resolved(requestId)
    answer.sent = true
  }
}
