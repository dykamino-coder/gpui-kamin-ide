// The questions (elicitations) a session asked its user. Only the session that
// asked a question takes its answer: a new session withdraws the old cards, a
// reattach keeps them (the server offers its open ones again). A plan is about
// the chat, not about the session: its card stays, and the decision goes to the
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
  /** The engine can start implementation as soon as it receives approval. */
  previousPermission?(): string | undefined
  /** The chat the plans are about. */
  conversation(): string | null | undefined
  /** Leaves Plan (for `mode`, when the person picked one) and tells the chat that
   *  its plan is approved; false: the chat could not take the message now. */
  saveDecision?(id: string, plan: string, approve: boolean, mode: unknown): Promise<boolean>
  approve(plan: string, mode: unknown): boolean
  /** Tells the chat, which stays in Plan, that its plan is not approved; false as above. */
  reject(plan: string): boolean
  /** The card waits without its session: `withdraw` when the chat goes on without it. */
  hold(requestId: string, plan: string, withdraw: () => void): () => void
  /** Draws the card of a plan that an earlier tab left open. */
  show(card: ElicitationRequest): void
  /** The decision did not reach the chat: the card opens again. */
  undelivered(requestId: string): void
}

export class TabElicitations {
  /** `chat`: where it was asked. `kept`: its session ended, the card stays; ends that. */
  private readonly pending = new Map<string, Question & { chat: string | null | undefined; kept?: () => void }>()
  // Keep answers until the server acknowledges them or lists the question as
  // closed. A successful socket send alone cannot prove server receipt.
  private readonly answers = new Map<string, { frame: Parameters<ElicitationPort['send']>[0]; sent: boolean }>()

  constructor(private readonly port: ElicitationPort) {}

  get busy(): boolean { return !!(this.pending.size || this.answers.size || this.saving.size) }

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
    const { plans } = this.port
    if (!plans) return
    this.pending.set(requestId, { requestId, toolName, message, chat: plans.conversation(), kept: this.hold(requestId, message) })
    plans.show(card)
  }

  /** The question ended without an answer from this chat: its card goes. */
  settle(requestId: string): void {
    const answer = this.answers.get(requestId)
    this.answers.delete(requestId)
    if (this.gone(requestId) && !answer?.sent) this.port.resolved(requestId)
  }

  private gone(requestId: string): boolean {
    this.pending.get(requestId)?.kept?.()
    return this.pending.delete(requestId)
  }

  private hold(requestId: string, plan: string): () => void {
    return this.port.plans!.hold(requestId, plan, () => this.settle(requestId))
  }

  /** A new server session: the old session's questions can no longer be answered. */
  withdrawAll(): void {
    for (const [requestId, question] of [...this.pending]) {
      if (question.toolName !== PLAN_TOOL || !question.chat || question.chat !== this.port.plans?.conversation()) this.close(requestId)
      else this.keep(requestId, question)
    }
  }

  private keep(requestId: string, question: Question & { kept?: () => void }): void {
    question.kept ??= this.hold(requestId, question.message)
    const answer = this.answers.get(requestId)?.frame
    this.answers.delete(requestId)
    if (answer) this.late(requestId, answer.action, answer.content)
  }

  private readonly saving = new Set<string>()

  private late(requestId: string, action: ElicitationAction, content?: Record<string, unknown>): void {
    const plans = this.port.plans!
    const question = this.pending.get(requestId)!
    const plan = question.message
    if (this.saving.has(requestId)) return
    if (!question.chat || question.chat !== plans.conversation()) return plans.undelivered(requestId)
    if (action !== 'dismiss' && plans.saveDecision) {
      this.saving.add(requestId)
      const finish = (ok: boolean) => {
        this.saving.delete(requestId)
        if (this.pending.get(requestId) !== question) return
        if (!ok) return plans.undelivered(requestId)
        this.gone(requestId)
        this.port.resolved(requestId)
      }
      try {
        void plans.saveDecision(requestId, plan, action === 'accept', content?.mode).then(finish, () => finish(false))
      } catch { finish(false) }
      return
    }
    // Dismiss takes the card away and tells the chat nothing.
    const told = action === 'accept' ? plans.approve(plan, content?.mode) : action === 'dismiss' || plans.reject(plan)
    if (!told) return plans.undelivered(requestId)
    this.gone(requestId)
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
    if (this.gone(requestId) && !answer?.sent) this.port.resolved(requestId, CONNECTION_LOST)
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
    if (question.toolName === PLAN_TOOL && action === 'accept') {
      const previous = this.port.plans?.previousPermission?.()
      if (previous) content = { ...content, workspacePermission: previous }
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
