// The questions (elicitations) a session asked its user. Only the session that
// asked a question takes its answer: a new session withdraws the old cards, a
// reattach keeps them (the server offers its open ones again).

export type ElicitationAction = 'accept' | 'deny' | 'dismiss'

export interface ElicitationPort {
  /** Sends `elicitation:response`; false when no open socket took it. */
  send(frame: { type: 'elicitation:response'; requestId: string; action: ElicitationAction; content?: Record<string, unknown> | undefined }): boolean
  /** A question arrived (the host shows its card and may notify). */
  asked(question: { requestId: string; toolName: string; message: string }): void
  /** The question's card goes (answered here, or ended without an answer). */
  resolved(requestId: string): void
  /** An answer the socket could not carry: the card is offered again. */
  undelivered(requestId: string): void
}

export class TabElicitations {
  private readonly pending = new Set<string>()

  constructor(private readonly port: ElicitationPort) {}

  has(requestId: string): boolean {
    return this.pending.has(requestId)
  }

  asked(question: { requestId: string; toolName: string; message: string }): void {
    this.pending.add(question.requestId)
    this.port.asked(question)
  }

  /** The question ended without an answer from this chat: its card goes. */
  settle(requestId: string): void {
    // An answer from this chat settled it already.
    if (this.pending.delete(requestId)) this.port.resolved(requestId)
  }

  /** A new server session: the old session's questions can no longer be answered. */
  withdrawAll(): void {
    for (const requestId of [...this.pending]) this.settle(requestId)
  }

  /** Answer a question this session asked ('unknown' otherwise). An answer the
   *  socket cannot carry now keeps the request open and offers its card again. */
  respond(requestId: string, action: ElicitationAction, content?: Record<string, unknown>): 'answered' | 'unknown' | 'undelivered' {
    if (!this.pending.has(requestId)) return 'unknown'
    if (!this.port.send({ type: 'elicitation:response', requestId, action, content })) {
      this.port.undelivered(requestId)
      return 'undelivered'
    }
    this.settle(requestId)
    return 'answered'
  }
}
