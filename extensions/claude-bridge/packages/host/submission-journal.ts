import { TranscriptClaims } from '@kamin/bridge-client/transcript'
import { endSubmission, type SubmissionUpdate } from '@kamin/bridge-submissions'
import { PendingReturns, type Returned } from './draft-recovery.js'
import type { SubmissionStorage } from './submission-state.js'
import { SubmissionWindow, type Held, type Receipt, type WindowLimits } from './submission-window.js'

/** Receipt status changes are written together: one write per burst. */
export const PERSIST_DELAY_MS = 200
const RETRY_DELAY_MS = 1_000

export type Publish = (channel: string, ...args: unknown[]) => void

export function consumeCommitted(receipt: Receipt): void {
  if (receipt.state === 'fallback' && receipt.committed && receipt.fallbackQueue && !receipt.fallbackQueue.consumed)
    receipt.fallbackQueue = { ...receipt.fallbackQueue, consumed: true }
}

/** The submissions a host holds, the transcript rows they own and the drafts
 *  waiting to go back, with their one durable copy. */
export class SubmissionJournal {
  /** By tab and id; its accept budget counts unfinished ones only. */
  readonly submissions: SubmissionWindow
  readonly rows = new TranscriptClaims()
  readonly returns: PendingReturns
  private timer: ReturnType<typeof setTimeout> | undefined
  private storageFailed = false

  constructor(readonly publish: Publish, private storage: SubmissionStorage | undefined,
    limits: WindowLimits, returned?: Returned) {
    this.returns = new PendingReturns(returned)
    // A native UUID still owns its transcript row after the receipt is evicted.
    // Keep that evidence in the same bounded, durable ledger as text matches.
    this.submissions = new SubmissionWindow(limits, (tabId, uuid) => {
      this.rows.remember(tabId, [{ entry: { type: 'user', uuid } }])
    })
  }

  load(): ReturnType<SubmissionStorage['load']> | undefined {
    return this.storage?.load()
  }

  receipts(tabId: string): SubmissionUpdate[] {
    return this.submissions.of(tabId).map(held => held.receipt)
  }

  /** A receipt changed in place: recount its window place, then tell every view. */
  changed(held: Held): void {
    consumeCommitted(held.receipt)
    this.submissions.update(held, held.receipt)
    this.persist()
    this.publish('session:submission', held.tabId, held.receipt)
  }

  /** No model read it: its draft goes back to its owner, once, and the message
   *  leaves the journal. The caller saves: a restart must not return it again. */
  giveBack(held: Held, warning: string): void {
    this.publish('session:submission', held.tabId, endSubmission({ id: held.id, text: held.receipt.text },
      { end: 'returned', warning, restore: held.source }))
    if (!held.receipt.kept) this.submissions.retire(held)
  }

  /** Retry one failed batch while idle. Explicit flush still retries on shutdown. */
  persist(retry = false): void {
    if (!this.storage || this.timer) return
    this.timer = setTimeout(() => { if (!this.save() && !retry) this.persist(true) }, retry ? RETRY_DELAY_MS : PERSIST_DELAY_MS)
    this.timer.unref?.()
  }

  flush(): void {
    if (this.timer || this.storageFailed) this.save()
  }

  /** A failed write retains pending returns until the next successful write. */
  save(): boolean {
    clearTimeout(this.timer)
    this.timer = undefined
    if (!this.storage) return true
    try {
      const submissions = [...this.submissions.all()].filter(held => held.digest !== undefined).map(held =>
        ({ tabId: held.tabId, digest: held.digest!, bytes: held.bytes, receipt: held.receipt as SubmissionUpdate & { text: string },
          ...(held.draft ? { draft: held.draft } : {}), ...(held.source ? { source: held.source } : {}) }))
      this.storage.save({ submissions, consumedRows: this.rows.snapshot(), settled: this.submissions.droppedIdentities() })
    } catch {
      if (!this.storageFailed) console.warn('Could not persist workspace submission state; new submissions are refused until it can be saved')
      this.storageFailed = true
      return false
    }
    if (this.storageFailed) console.warn('Workspace submission state saved again; submissions accepted')
    this.returns.saved()
    this.storageFailed = false
    return true
  }
}
