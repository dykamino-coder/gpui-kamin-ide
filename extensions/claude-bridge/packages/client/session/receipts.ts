// The receipts of a BridgeSession: every row change goes to the listeners, and
// the final outcome of the latest messages is kept, so waiting for a message
// that already settled answers at once instead of timing out.
import { isFinal, type SubmissionUpdate } from '@kamin/bridge-submissions'
import { Channel, type Unsubscribe } from './util.js'
import { wait, type Lifetime, type WaitOptions } from './wait.js'

/** How many final outcomes are kept (the newest; one row each). A row is
 *  final by the submission contract's one rule (isFinal): its outcome never reverts. */
export const SETTLED_LIMIT = 256
/** How long settled() waits by default. */
export const SETTLED_WAIT_MS = 120_000

/** A refused action on a row (a dialog that changed under the click). */
export interface ActionRefusal {
  id: string
  warning?: string | undefined
  /** The dialog epoch to use for a new close-dialog on this row. */
  dialogEpoch?: string | undefined
}

export class SessionReceipts {
  private readonly rows: Channel<SubmissionUpdate>
  private readonly refusals: Channel<ActionRefusal>
  private readonly finals = new Map<string, SubmissionUpdate>()

  constructor(fault: (error: unknown) => void) {
    this.rows = new Channel(fault)
    this.refusals = new Channel(fault)
  }

  emit(update: SubmissionUpdate): void {
    if (update.actionRejected) {
      const { dialogEpoch, warning } = update
      this.refusals.emit({ id: update.id, warning, dialogEpoch })
    } else if (isFinal(update)) {
      this.finals.delete(update.id)
      this.finals.set(update.id, update)
      if (this.finals.size > SETTLED_LIMIT) this.finals.delete(this.finals.keys().next().value!)
    }
    this.rows.emit(update)
  }

  on(listener: (update: SubmissionUpdate) => void): Unsubscribe {
    return this.rows.on(listener)
  }
  onActionRefused(listener: (refusal: ActionRefusal) => void): Unsubscribe {
    return this.refusals.on(listener)
  }

  /** The final row of `id`: at once when it is already known. Rejects with a
   *  SessionError: `timeout`, `aborted`, or `closed` when the session ends
   *  first (a known final row still answers after close). */
  settled(id: string, life: Lifetime, options: WaitOptions): Promise<SubmissionUpdate> {
    const known = this.finals.get(id)
    if (known) return Promise.resolve(known)
    return wait<SubmissionUpdate>(`final receipt for ${id}`, life, options, SETTLED_WAIT_MS, (resolve) =>
      this.rows.on((update) => {
        if (update.id === id && !update.actionRejected && isFinal(update)) resolve(update)
      }),
    )
  }
}