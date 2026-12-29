import { ChatRecords } from './chat-records.js'
import type { WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'
import { flushStateWrites } from './state-writer.js'
import { TranscriptClaims } from '@kamin/bridge-client/transcript'
import { endSubmission, type SubmissionUpdate } from '@kamin/bridge-submissions'
import { PendingReturns, type Returned } from './draft-recovery.js'
import { durable, observation, owner, Reservations } from './submission-lifetime.js'
import { deliveryKey, type Delivery, type DurableSubmission, type SubmissionStorage } from './submission-state.js'
import type { Address } from './submission-address.js'
import { SubmissionWindow, type Held, type SentDraft, type Receipt, type WindowLimits } from './submission-window.js'

/** Receipt status changes are written together: one write per burst. */
export const PERSIST_DELAY_MS = 200
const RETRY_DELAY_MS = 1_000

export type Target = Address & Pick<Delivery, 'model' | 'effort'> & { session: string | undefined; continuedFrom?: string[]; leaving?: string }
export interface DeliveryPort {
  draftOwner?(tab: string): string
  target(tab: string): Target | undefined
  wake(tab: string): void
  notice?(tab: string, text: string): void
  send(tab: string, text: string, id: string, source?: SentDraft): boolean
  steer(tab: string, id: string): void
  restore(tab: string, items: SentDraft[], ids: string[], byPerson: boolean): boolean | Promise<boolean>
  rescue(pick: Pick<Target, 'cwd' | 'engine' | 'model' | 'effort'>): string | Promise<string>
}

export type Publish = (channel: string, ...args: unknown[]) => void

export function consumeCommitted(receipt: Receipt): void {
  if (receipt.state === 'fallback' && receipt.committed && receipt.fallbackQueue && !receipt.fallbackQueue.consumed)
    receipt.fallbackQueue = { ...receipt.fallbackQueue, consumed: true }
}

/** The submissions a host holds, the rows they own and the drafts waiting to go back, with their one durable copy. */
export class SubmissionJournal {
  delivery?: import('./host-delivery.js').HostDelivery
  readonly submissions: SubmissionWindow
  readonly reservations = new Reservations()
  readonly chats = new ChatRecords(() => { if (this.history) this.persist() })
  history?: () => string[]
  get parked() { return this.submissions.parked }

  hasRoom(bytes: number) {
    return this.submissions.hasRoom(bytes + this.reservations.bytes, this.reservations.size)
  }

  detach(held: Held) {
    this.submissions.park(held)
    this.persist()
  }

  leave(tab: string) { this.reservations.leave(tab) }

  prior(tab: string, id: string, address: unknown, digest: string): string | undefined {
    const held = this.submissions.get(tab, id)
    const key = this.delivery?.key(tab, address as Address | undefined)
    const pending = this.reservations.prior(tab, key, id)
    if (pending) return pending
    if (held?.digest === digest &&
        (!held.delivery || (this.delivery?.current(tab, held.delivery) && key === this.delivery.key(tab)))) {
      this.announce(tab, held.receipt)
      return digest
    }
    const old = address as Address | undefined
    const settled = this.submissions.settled(key ?? tab, id) ??
      (old?.conversation ? this.submissions.settled(deliveryKey({ ...old, chatKey: undefined }), id) : undefined)
    if (settled && settled[2] === digest && key === this.delivery?.key(tab)) {
      // Only committed messages had address-keyed barriers in the older format.
      const outcome = settled[3] ?? (key ? 'committed' : 'uncertain')
      this.announce(tab, outcome === 'committed' ? { id, state: 'read', committed: true } : { id, state: outcome })
    }
    if (key && !settled)
      for (const item of this.parked) if (owner(item) === key && item.receipt.id === id) {
        if (digest === item.digest && key === this.delivery?.key(tab)) this.announce(tab, item.receipt)
        return item.digest
      }
    return settled?.[2] ?? this.submissions.identity(tab, id)
  }

  disconnect(): void {
    this.reservations.leave()
    this.submissions.clear(!!this.delivery)
    this.persist()
  }

  readonly rows = new TranscriptClaims()
  readonly returns: PendingReturns
  private timer: ReturnType<typeof setTimeout> | undefined
  private storageFailed = false

  constructor(readonly publish: Publish, private storage: SubmissionStorage | undefined,
    limits: WindowLimits, returned?: Returned) {
    this.returns = new PendingReturns(returned)
    // Transcript claims survive eviction of the receipt.
    this.submissions = new SubmissionWindow(limits, (tabId, uuid) => {
      this.rows.remember(tabId, [{ entry: { type: 'user', uuid } }])
    })
  }

  load(): ReturnType<SubmissionStorage['load']> | undefined {
    const state = this.storage?.load()
    this.chats.load(state?.chats)
    return state
  }

  receipts(tabId: string): SubmissionUpdate[] {
    return this.submissions.of(tabId).map(held => held.receipt)
  }

  private announce(tab: string, receipt: SubmissionUpdate) {
    this.publish('session:submission', tab, receipt)
  }

  /** A receipt changed in place: recount its window place, then tell every view (unless quiet). */
  changed(held: Held, quiet = false): void {
    consumeCommitted(held.receipt)
    this.submissions.update(held, held.receipt)
    this.persist()
    if (!quiet) this.announce(held.tabId, held.receipt)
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

  refuse(args: unknown[], warning: string): void {
    const tabId = args[0] as string, id = args[2] as string
    this.publishReturn(tabId, endSubmission({ id, text: args[1] as string },
      { end: 'returned', warning, restore: args[3] && typeof args[3] === 'object' ? args[3] as WorkspaceDraft : undefined }), () => {
      const echoed = this.submissions.get(tabId, id)
      if (echoed && observation(echoed) && echoed.receipt.rejected && !echoed.receipt.kept) this.submissions.remove(echoed)
    })
  }

  /** The draft marker precedes notification and prevents a second return after restart. */
  giveBack(held: Held, warning: string): void {
    this.publishReturn(held.tabId, endSubmission({ id: held.id, text: held.receipt.text },
      { end: 'returned', warning, restore: held.source }), () => {
      this.submissions.retire(held)
    })
  }

  persist(retry = false): void {
    if (!this.storage || this.timer) return
    this.timer = setTimeout(() => this.commit(!retry), retry ? RETRY_DELAY_MS : PERSIST_DELAY_MS)
    this.timer.unref?.()
  }

  commit(again = true): void {
    const settle = (ok: boolean) => { if (!ok && again) this.persist(true) }
    const saved = this.save()
    if (typeof saved === 'boolean') settle(saved)
    else void saved.then(settle)
  }

  private pending?: Promise<boolean>
  accept(row: DurableSubmission, address: unknown, refused: () => void, card?: Delivery['card']): boolean | Promise<boolean> {
    this.delivery?.address(row, address as Address | undefined)
    if (card && row.delivery) row.delivery.card = card
    const { tabId, receipt } = row
    const release = this.reservations.begin(row)
    const finish = (ok: boolean) => {
      const left = release()
      if (!ok) {
        if (!left) refused()
        return false
      }
      if (left) {
        if (row.delivery) row.delivery.returning = true
        this.submissions.park(row)
        this.persist()
      } else {
        this.submissions.add(tabId, receipt.id, receipt, row.digest, row.bytes, row.draft, row.source, row.delivery)
        if (!row.delivery || this.delivery?.belongs(tabId, row.delivery)) this.announce(tabId, receipt)
      }
      return true
    }
    const saved = this.write()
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
      // Nothing left to write is a finished save.
      return performance.now() < end && await this.flush() !== false
    }
    try { return await Promise.race([flush(), deadline]) } finally { clearTimeout(timer) }
  }

  flush() {
    if (this.timer || this.storageFailed || this.chats.dirty) return this.save()
    return this.pending
  }

  save(): boolean | Promise<boolean> {
    return this.reservations.busy?.then(() => this.save()) ?? this.write()
  }

  private write(): boolean | Promise<boolean> {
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
      const submissions = [...this.submissions.all()].filter(h => h.digest !== undefined).map(durable)
      submissions.push(...this.parked, ...this.reservations.items())
      const settled = this.submissions.droppedIdentities()
      const refs = new Set([...settled.map(s => s[0]), ...submissions.map(owner)])
      const catalog = this.chats.snapshot(refs, this.history?.())
      const commit = this.storage.save({ chats: catalog.rows, submissions, consumedRows: this.rows.snapshot(), settled })
      const done = () => { catalog.saved(); return saved() }
      if (!commit) return done()
      return this.pending = commit.then(done, failed)
    } catch { return failed() }
  }
}
