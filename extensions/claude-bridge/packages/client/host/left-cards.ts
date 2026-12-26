// The cards of a tab whose call has ended: a question and a plan stay open, as
// they are about the chat. The person can answer them, or go on without: then
// the chat shows the call as not answered, and its card goes with that. A
// message decides it, not the recorded end of the call: that is written while
// the card still waits.
import { movesOn, wentOn, type Asked } from '../session/asked-calls.js'
import type { ConversationRecord } from '../session/conversation-records.js'

export class LeftCards {
  private readonly cards = new Map<string, { asked: Asked; withdraw: () => void }>()

  /** `rows`: what the tab has of its chat, in the order of the chat. */
  constructor(private readonly rows: () => readonly ConversationRecord[]) {}

  /** The card waits without its call; `withdraw` when the person went on. Returns its release. */
  hold(requestId: string, asked: Asked, withdraw: () => void): () => void {
    this.cards.set(requestId, { asked, withdraw })
    return () => { this.cards.delete(requestId) }
  }

  /** The chat's history came, or these rows were just written. */
  read(live: readonly ConversationRecord[] = []): void {
    if (!this.cards.size) return
    const rows = this.rows()
    // The call can lie before what this tab has of the chat. A message that
    // comes while its card is open is later than the call all the same.
    const now = live.some(movesOn)
    for (const [requestId, { asked, withdraw }] of [...this.cards]) {
      if (!(wentOn(rows, asked) ?? now)) continue
      this.cards.delete(requestId)
      withdraw()
    }
  }
}
