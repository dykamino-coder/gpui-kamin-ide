import { inFlight } from './closing-queue.js'
import type { SubmissionJournal } from './submission-journal.js'
import type { Delivery } from './submission-state.js'
import type { Held } from './submission-window.js'

const RECALLED = 'The connection was lost as this message left. If it did not arrive, it comes back to the input.'

/** Messages the person takes back while nobody knows whether they arrived. */
export class RecalledMessages {
  /** In this run. */
  private readonly recalled = new WeakSet<Delivery>()
  constructor(private readonly journal: SubmissionJournal) {}

  /** Those that left on a connection that is gone, when the chat's new one has not said whether they arrived. One on
   *  a connection that seems alive is for the server to return. If that connection turns out dead, the press counts. */
  take(tab: string, session: string | undefined, away: boolean, id?: string): Held[] {
    const own = this.journal.submissions.of(tab).filter(h => inFlight(h) && h.receipt.state === 'queued' && (!id || h.id === id))
    const lost = own.filter(h => away || h.delivery!.attempt!.session !== session)
    for (const h of own) if (!lost.includes(h)) this.mark(h)
    if (own.length > lost.length) this.journal.persist()
    return lost
  }

  private mark(h: Held): void {
    h.delivery!.returning = true
    this.recalled.add(h.delivery!)
  }

  /** One that proves not to have arrived goes to the input, not to the agent. */
  async recall(rows: Held[]): Promise<void> {
    for (const h of rows) {
      this.mark(h)
      Object.assign(h.receipt, { warning: RECALLED, cancelable: false, actions: [] })
      this.journal.changed(h)
    }
    await this.journal.save()
  }

  all(rows: Array<{ delivery: Delivery }>): boolean { return rows.every(({ delivery }) => this.recalled.has(delivery)) }
}