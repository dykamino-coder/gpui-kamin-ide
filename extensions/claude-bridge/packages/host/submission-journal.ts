import type { WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'
import { flushStateWrites } from './state-writer.js'
import { TranscriptClaims } from '@kamin/bridge-client/transcript'
import { endSubmission, type SubmissionUpdate } from '@kamin/bridge-submissions'
import { PendingReturns, type Returned } from './draft-recovery.js'
import { deliveryKey, type DurableSubmission, type SubmissionStorage } from './submission-state.js'
import { SubmissionWindow, type Address, type Held, type SentDraft, type Receipt, type WindowLimits } from './submission-window.js'

/** Receipt status changes are written together: one write per burst. */
export const PERSIST_DELAY_MS = 200
const RETRY_DELAY_MS = 1_000

export type Target = Address & { session: string | undefined }
export interface DeliveryPort {
  owner?(): () => boolean
  target(tab: string): Target | undefined
  wake(tab: string): void
  notice?(tab: string, text: string): void
  send(tab: string, text: string, id: string, source?: SentDraft): boolean
  steer(tab: string, id: string): void
  restore(tab: string, items: SentDraft[], ids: string[]): boolean | Promise<boolean>
  rescue(cwd: string): string
}

export type Publish = (channel: string, ...args: unknown[]) => void

export function consumeCommitted(receipt: Receipt): void {
  if (receipt.state === 'fallback' && receipt.committed && receipt.fallbackQueue && !receipt.fallbackQueue.consumed)
    receipt.fallbackQueue = { ...receipt.fallbackQueue, consumed: true }
}

/** The submissions a host holds, the transcript rows they own and the drafts
 *  waiting to go back, with their one durable copy. */
export class SubmissionJournal {
  delivery?: import('./host-delivery.js').HostDelivery
  /** By tab and id; its accept budget counts unfinished ones only. */
  readonly submissions: SubmissionWindow
  /** Unsettled submissions without an open tab. Never part of a view snapshot. */
  readonly parked = new Set<DurableSubmission>()

  park(item: DurableSubmission): void {
    if (!item.delivery?.conversation) return this.submissions.remember(item)
    const receipt = item.receipt
    if (!receipt.kept && (receipt.committed || receipt.state === 'cancelled' || receipt.fallbackQueue?.dismissed))
      return this.submissions.remember(item)
    this.parked.add({ ...item, tabId: deliveryKey(item.delivery) })
  }

  private durable(held: Held): DurableSubmission {
    return { tabId: held.tabId, digest: held.digest!, bytes: held.bytes, receipt: held.receipt as DurableSubmission['receipt'],
      ...(held.delivery ? { delivery: held.delivery } : {}), ...(held.draft ? { draft: held.draft } : {}),
      ...(held.source ? { source: held.source } : {}) }
  }

  detach(held: Held): void {
    if (held.digest) this.park(this.durable(held))
    this.submissions.remove(held)
    this.persist()
  }

  prior(tab: string, id: string, address: unknown, digest: string): string | undefined {
    const held = this.submissions.get(tab, id)
    const key = this.delivery?.key(tab, address as Address | undefined)
    if (held?.digest === digest && !this.writing.has(held.receipt) &&
        (!held.delivery || (this.delivery?.current(tab, held.delivery) && key === this.delivery.key(tab)))) {
      this.announce(tab, held.receipt)
      return digest
    }
    const settled = this.submissions.settled(key ?? tab, id)
    if (settled && settled[2] === digest && key === this.delivery?.key(tab)) {
      // Only committed messages had address-keyed barriers in the older format.
      const outcome = settled[3] ?? (key ? 'committed' : 'uncertain')
      this.announce(tab, outcome === 'committed' ? { id, state: 'read', committed: true } : { id, state: outcome })
    }
    if (key && !settled)
      for (const item of this.parked) if (item.tabId === key && item.receipt.id === id) return item.digest
    return settled?.[2] ?? this.submissions.identity(tab, id)
  }

  disconnect(): void {
    if (this.delivery) for (const held of this.submissions.all()) this.detach(held)
    const retained = this.delivery ? this.submissions.droppedIdentities() : []
    this.submissions.clear()
    this.submissions.restoreDropped(retained)
  }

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

  private announce(tab: string, receipt: SubmissionUpdate) {
    this.publish('session:submission', tab, receipt)
  }

  /** A receipt changed in place: recount its window place, then tell every view. */
  changed(held: Held): void {
    consumeCommitted(held.receipt)
    this.submissions.update(held, held.receipt)
    this.persist()
    if (!this.writing.has(held.receipt)) this.announce(held.tabId, held.receipt)
  }

  // The broadcast re-enters the ledger synchronously. If it needs to write a
  // draft first, keep the original receipt recoverable until that succeeds.
  private readonly returning = new WeakMap<object, Promise<void>>()

  defer(update: object, job: Promise<void>) {
    this.returning.set(update, job)
    void job.catch(error => console.warn('[bridge] Could not return message', error))
    return false as const
  }

  publishReturn(tabId: string, update: object, finish: () => void) {
    this.publish('session:submission', tabId, update)
    const pending = this.returning.get(update)
    if (pending) void pending.then(() => { finish(); this.commit() }, () => {})
    else finish()
  }

  /** Return the unsent draft without retaining a receipt. */
  refuse(args: unknown[], warning: string): void {
    const tabId = args[0] as string, id = args[2] as string
    this.publishReturn(tabId, endSubmission({ id, text: args[1] as string },
      { end: 'returned', warning, restore: args[3] && typeof args[3] === 'object' ? args[3] as WorkspaceDraft : undefined }), () => {
      const echoed = this.submissions.get(tabId, id)
      if (echoed?.receipt.rejected && !echoed.receipt.kept) this.submissions.remove(echoed)
    })
  }

  /** No model read it: its draft goes back to its owner, once, and the message
   *  leaves the journal. The draft is on disk with a mark of this message before
   *  any view hears of it. The caller commits: until that write is done, the mark
   *  keeps a restart from returning the message again. */
  giveBack(held: Held, warning: string): void {
    this.publishReturn(held.tabId, endSubmission({ id: held.id, text: held.receipt.text },
      { end: 'returned', warning, restore: held.source }), () => {
      if (!held.receipt.kept) this.submissions.returned(held)
    })
  }

  /** Retry one failed batch while idle. Explicit flush still retries on shutdown. */
  persist(retry = false): void {
    if (!this.storage || this.timer) return
    this.timer = setTimeout(() => this.commit(!retry), retry ? RETRY_DELAY_MS : PERSIST_DELAY_MS)
    this.timer.unref?.()
  }

  /** Written at once; a failed write is repeated. It can also fail for the one
   *  before it in the queue (submission-state.ts). */
  commit(again = true): void {
    const settle = (ok: boolean) => { if (!ok && again) this.persist(true) }
    const saved = this.save()
    if (typeof saved === 'boolean') settle(saved)
    else void saved.then(settle)
  }

  private pending?: Promise<boolean>
  readonly writing = new Set<SubmissionUpdate>()

  accept(held: Held, address: unknown, publish: () => void, refused: () => void, card?: import('./submission-state.js').Delivery['card']): boolean | Promise<boolean> {
    this.delivery?.address(held, address as Address | undefined)
    if (card && held.delivery) held.delivery.card = card
    const { tabId, receipt } = held
    this.writing.add(receipt)
    const finish = (ok: boolean) => {
      this.writing.delete(receipt)
      if (this.submissions.get(tabId, receipt.id) !== held) return false
      if (!ok) {
        this.submissions.remove(held)
        refused()
        return false
      }
      if (!held.delivery || this.delivery?.belongs(tabId, held.delivery)) publish()
      return true
    }
    const saved = this.save()
    return typeof saved === 'boolean' ? finish(saved) : saved.then(finish)
  }

  /** One shutdown deadline covers the first save, draft writes and the
   * final ledger update caused by returning a message. */
  async drain(timeout: number) {
    const end = performance.now() + timeout
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), timeout) })
    const flush = async () => {
      const first = this.flush()
      if (!await flushStateWrites(Math.max(0, end - performance.now())) || await first === false) return false
      return performance.now() < end && this.flush()
    }
    try { return await Promise.race([flush(), deadline]) } finally { clearTimeout(timer) }
  }

  flush() {
    if (this.timer || this.storageFailed) return this.save()
    return this.pending
  }

  /** A failed write retains pending returns until the next successful write. */
  save(): boolean | Promise<boolean> {
    clearTimeout(this.timer)
    this.timer = undefined
    if (!this.storage) return true
    const markers = new Map(this.returns)
    const failed = () => {
      if (!this.storageFailed) console.warn('Could not persist workspace submission state; new submissions are refused until it can be saved')
      this.storageFailed = true
      return false
    }
    const saved = () => {
      if (this.storageFailed) console.warn('Workspace submission state saved again; submissions accepted')
      for (const [tab, marker] of markers) {
        if (this.returns.get(tab) !== marker) continue
        marker.acknowledge()
        this.returns.delete(tab)
      }
      this.storageFailed = false
      return true
    }
    try {
      const submissions = [...this.submissions.all()].filter(h => h.digest !== undefined).map(h => this.durable(h))
      submissions.push(...this.parked)
      const commit = this.storage.save({ submissions, consumedRows: this.rows.snapshot(), settled: this.submissions.droppedIdentities() })
      if (!commit) return saved()
      return this.pending = commit.then(saved, failed)
    } catch { return failed() }
  }
}
