// The questions (elicitations) a session asked its user. Only the session that
// asked a question takes its answer: a new session withdraws the old cards, a
// reattach keeps them (the server offers its open ones again).

export type ElicitationAction = 'accept' | 'deny' | 'dismiss'

/** A card closed automatically because its connection or session went: no
 *  person answered it, and it takes no answer any more. */
export const CONNECTION_LOST = 'connection-lost'

export interface ElicitationPort {
  /** Sends `elicitation:response`; false when no open socket took it. */
  send(frame: { type: 'elicitation:response'; requestId: string; action: ElicitationAction; content?: Record<string, unknown> | undefined }): boolean
  /** A question arrived (the host shows its card and may notify). */
  asked(question: { requestId: string; toolName: string; message: string }): void
  /** The question's card goes (answered here, or ended without an answer);
   *  `closed`: ended by the connection, the card shows it cancelled. */
  resolved(requestId: string, closed?: typeof CONNECTION_LOST): void
}

export class TabElicitations {
  private readonly pending = new Set<string>()
  // Keep answers until the server acknowledges them or lists the question as
  // closed. A successful socket send alone cannot prove server receipt.
  private readonly answers = new Map<string, { frame: Parameters<ElicitationPort['send']>[0]; sent: boolean }>()

  constructor(private readonly port: ElicitationPort) {}

  has(requestId: string): boolean {
    return this.pending.has(requestId)
  }

  asked(question: { requestId: string; toolName: string; message: string }): boolean {
    if (this.answers.has(question.requestId)) return false
    this.pending.add(question.requestId)
    this.port.asked(question)
    return true
  }

  /** The question ended without an answer from this chat: its card goes. */
  settle(requestId: string): void {
    const answer = this.answers.get(requestId)
    this.answers.delete(requestId)
    if (this.pending.delete(requestId) && !answer?.sent) this.port.resolved(requestId)
  }

  /** A new server session: the old session's questions can no longer be answered. */
  withdrawAll(): void {
    for (const requestId of [...this.pending]) this.close(requestId)
  }

  /** After a reattach: `open` are the questions the server still asks. Any
   *  other was ended while the socket was away and can no longer be answered. */
  reconcile(open: readonly string[]): void {
    const asked = new Set(open)
    for (const requestId of [...this.pending]) {
      if (!asked.has(requestId)) this.close(requestId)
      else this.deliver(requestId)
    }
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
    if (!this.pending.has(requestId) || this.answers.has(requestId)) return 'unknown'
    this.answers.set(requestId, { frame: { type: 'elicitation:response', requestId, action, content }, sent: false })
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
