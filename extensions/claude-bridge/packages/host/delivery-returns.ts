// A message this host holds and cannot deliver goes back to the person: into its
// chat's input, or into a chat of its own when that one is gone. Once.
import { withoutBridgeContext } from '@kamin/bridge-submissions'
import type { HostDelivery } from './host-delivery.js'
import { confirmReturns } from './submission-lifetime.js'
import type { DeliveryPort, SubmissionJournal } from './submission-journal.js'
import { bySelection, type Delivery } from './submission-state.js'
import type { Held } from './submission-window.js'

export type Local = Held & { delivery: Delivery }
/** Why a message is a draft again, in a chat of its own. */
export const CHAT_CLOSED = 'The original chat closed. Check this draft before sending.'
export const CHAT_CLOSED_UNCONFIRMED = 'The original chat closed before delivery was confirmed. Check the conversation before sending this draft.'
export const CHAT_NOT_OPENED = 'The original chat could not be opened. Check this draft before sending.'
const BACK = 'Your queued messages are back in the input.'

export class DeliveryReturns {
  private readonly returning = new WeakSet<Delivery>()

  constructor(private journal: SubmissionJournal, private port: DeliveryPort, private active: () => boolean,
    private chat: Pick<HostDelivery, 'capture' | 'belongs'>) {}

  has(delivery: Delivery) { return this.returning.has(delivery) }

  rescue(rows: Local[]): Promise<void> | undefined {
    if (!rows.length || !this.active()) return
    // Finding the place takes a moment: nothing else may take the messages meanwhile.
    for (const h of rows) {
      this.hold(h)
      this.journal.detach(h)
    }
    return Promise.all(bySelection(rows).map(async group => {
      const { cwd, engine, model, effort } = group[0]!.delivery
      try { await this.restore(await this.port.rescue({ cwd, engine, model, effort }), group, { separate: true }) }
      finally { for (const h of group) this.returning.delete(h.delivery) }
    })).then(() => {})
  }

  private hold(h: Local): void {
    this.returning.add(h.delivery)
    h.delivery.returning = true
    delete h.delivery.attempt
  }

  async restore(tab: string, rows: Local[], { separate = false, asked = false, reason = '' } = {}): Promise<void> {
    const destination = this.chat.capture(tab)
    if (!destination) return
    if (!separate && rows.some(h => !this.chat.belongs(tab, h.delivery))) return this.rescue(rows)
    // The original row owns the source throughout; a recovery tab changes only where the draft goes.
    for (const h of rows) {
      this.hold(h)
      h.delivery.returnTo = this.port.draftOwner?.(tab) ?? tab
    }
    try {
      if (!await this.journal.save() || !this.active()) return
      if (!this.chat.belongs(tab, destination)) {
        if (!separate) await this.rescue(rows)
        return
      }
      const drafts = rows.map(h => h.source ?? { text: withoutBridgeContext(h.receipt.text!), attachments: [] })
      if (!await this.port.restore(tab, drafts, rows.map(h => h.id), asked)) return
      if (this.active() && this.chat.belongs(tab, destination)) {
        // A chat of its own came with its notice (message-ledgers.ts).
        if (!separate && rows.some(h => h.delivery.engine !== destination.engine))
          this.port.notice?.(tab, `${reason || 'The message was for another engine.'} ${BACK}`)
        this.journal.returns.track(tab)
      }
      confirmReturns(this.journal, new Set(rows.map(h => h.delivery)))
      await this.journal.save()
    } finally {
      for (const h of rows) this.returning.delete(h.delivery)
    }
  }
}
