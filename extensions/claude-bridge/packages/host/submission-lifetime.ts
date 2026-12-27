import { endSubmission } from '@kamin/bridge-submissions'
import type { SubmissionJournal, Target } from './submission-journal.js'
import { deliveryKey, type Delivery, type DurableSubmission, type Settled } from './submission-state.js'
import type { Address, Held, Receipt, WindowLimits } from './submission-window.js'

const proved = Symbol('submission outcome')
export type Proof = { readonly [proved]: true; outcome: NonNullable<Settled[3]> }

/** A queued, sending, read-only or uncertain status cannot release the source.
 * A kept refusal still owns the input until the user resolves it. */
export function proof(receipt: Receipt): Proof | undefined {
  if (receipt.kept) return
  if (receipt.committed) return { [proved]: true, outcome: 'committed' }
  if (receipt.state === 'cancelled') return { [proved]: true, outcome: 'cancelled' }
  if (receipt.fallbackQueue?.dismissed) return { [proved]: true, outcome: 'uncertain' }
}

/** A draft commit belongs to the deliveries that started it. A tab can
 * disappear or rebind during the write. Resolve the batch once, against
 * current records, without looking up any tab by its former name. */
export function confirmReturns(journal: SubmissionJournal, deliveries: Set<Delivery>) {
  const window = journal.submissions
  for (const row of [...window.parked, ...window.all()]) {
    if (!row.delivery || !deliveries.has(row.delivery)) continue
    Object.assign(row.receipt, endSubmission(row.receipt, { end: 'withdrawn' }))
    if ('open' in row) journal.changed(row)
    else window.retire(row)
  }
}

// While a file is unreadable a live socket may already have supplied
// the missing receipt. Only the attempted session can settle that id.
export function acceptObserved(journal: SubmissionJournal, item: DurableSubmission) {
  const attempt = item.delivery?.attempt
  if (!attempt || proof(item.receipt)) return
  const h = journal.submissions.get(item.tabId, item.receipt.id)
  if (!h || !observation(h) || !h.receipt.committed || h.receipt.sessionId !== attempt.session) return
  Object.assign(item.receipt, { committed: true, state: 'read', actions: [], warning: undefined })
  journal.persist()
}

export function observation(h: Held): h is Held & { digest?: undefined } {
  return h.digest === undefined
}

export function owner(item: Pick<Held, 'tabId' | 'delivery'>): string {
  return item.delivery?.conversation ? deliveryKey(item.delivery) : item.tabId
}

export function durable(h: Held): DurableSubmission {
  if (!h.digest || typeof h.receipt.text !== 'string') throw new Error('Not a durable submission')
  return { tabId: h.tabId, digest: h.digest, bytes: h.bytes, receipt: h.receipt as DurableSubmission['receipt'],
    ...(h.delivery ? { delivery: h.delivery } : {}), ...(h.draft ? { draft: h.draft } : {}),
    ...(h.source ? { source: h.source } : {}) }
}

/** Not part of the journal or any tab until the admission write succeeds.
 * Only another admission snapshot may include a pending reservation. */
export class Reservations {
  private readonly pending = new Map<DurableSubmission, { left: boolean }>()
  private idle?: () => void
  busy?: Promise<void>
  bytes = 0
  get size() { return this.pending.size }
  items() { return this.pending.keys() }

  prior(tab: string, key: string | undefined, id: string) {
    for (const row of this.pending.keys()) {
      if (row.receipt.id === id && (tab === row.tabId || key === owner(row))) return row.digest
    }
  }

  leave(tab?: string) {
    for (const [row, status] of this.pending) if (!tab || row.tabId === tab) status.left = true
  }

  begin(row: DurableSubmission) {
    const status = { left: false }
    const size = row.bytes + Buffer.byteLength(row.source?.text ?? '')
    if (!this.busy) this.busy = new Promise(resolve => { this.idle = resolve })
    this.pending.set(row, status)
    this.bytes += size
    return () => {
      this.pending.delete(row)
      this.bytes -= size
      if (!this.pending.size) {
        this.busy = undefined
        this.idle?.()
        this.idle = undefined
      }
      return status.left
    }
  }
}

export function pendingAddress(route: Address, current?: Target): Address {
  if (!route.conversation && route.engine === current?.engine && route.cwd === current.cwd)
    return { ...route, conversation: current.conversation }
  return { ...route }
}

// A new conversation initially has only a tab. Bind that provisional
// address once, without adopting a reservation before its write succeeds.
export function identify(journal: SubmissionJournal, tab: string, target?: Target) {
  if (!target?.conversation) return
  const key = deliveryKey(target)
  const bind = (route?: Delivery) => {
    if (!route || route.conversation || route.engine !== target.engine || route.cwd !== target.cwd ||
        (target.session && route.attempt && route.attempt.session !== target.session)) return false
    route.conversation = target.conversation
    return true
  }
  let changed = journal.submissions.bindHistory(tab, key)
  for (const row of journal.reservations.items()) if (row.tabId === tab && bind(row.delivery)) changed = true
  for (const row of journal.submissions.of(tab)) if (bind(row.delivery)) changed = true
  for (const row of journal.parked) if (row.tabId === tab && bind(row.delivery)) {
    row.tabId = key
    changed = true
  }
  if (changed) journal.commit()
  return key
}

export class Identities {
  private dropped = new Map<string, Map<string, Settled>>()
  private droppedOrder = new Map<string, Settled>()
  constructor(private limits: WindowLimits) {}

  get(tab: string, id: string) { return this.dropped.get(tab)?.get(id) }
  entries() { return [...this.droppedOrder.values()] }
  bind(tab: string, key: string) {
    const entries = this.dropped.get(tab)
    if (!entries || tab === key) return false
    this.forget(tab)
    for (const [, id, digest, outcome] of entries.values()) this.remember([key, id, digest, outcome])
    return true
  }

  forget(tab: string) {
    for (const id of this.dropped.get(tab)?.keys() ?? []) this.droppedOrder.delete(droppedKey(tab, id))
    this.dropped.delete(tab)
  }
  clear() {
    this.dropped.clear()
    this.droppedOrder.clear()
  }

  remember(entry: Settled): void {
    const [tabId, id] = entry
    let ids = this.dropped.get(tabId)
    if (!ids) this.dropped.set(tabId, ids = new Map())
    ids.delete(id)
    ids.set(id, entry)
    this.droppedOrder.delete(droppedKey(tabId, id))
    this.droppedOrder.set(droppedKey(tabId, id), entry)
    if (ids.size > this.limits.identities) this.undrop(tabId, ids.keys().next().value as string)
    while (this.droppedOrder.size > this.limits.identitiesTotal) {
      const [oldTab, oldId] = this.droppedOrder.values().next().value as Settled
      this.undrop(oldTab, oldId)
    }
  }

  private undrop(tabId: string, id: string): void {
    const ids = this.dropped.get(tabId)
    ids?.delete(id)
    if (ids && !ids.size) this.dropped.delete(tabId)
    this.droppedOrder.delete(droppedKey(tabId, id))
  }
}

const droppedKey = (tabId: string, id: string): string => JSON.stringify([tabId, id])
