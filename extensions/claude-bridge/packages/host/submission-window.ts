import { deliveryKey, type Settled } from './submission-state.js'
import { unresolvedReceipt, type SubmissionUpdate } from '@kamin/bridge-submissions'

/** How much the host holds. Unfinished messages are what it must deliver;
 * finished ones only feed views and the duplicate barrier. Together they stay
 * within what the durable state accepts (10000 entries, 32 MiB of text). */
export interface WindowLimits {
  /** Unfinished messages across all tabs. */
  open: number
  openBytes: number
  /** Finished receipts kept with their text, oldest dropped first. */
  retained: number
  retainedBytes: number
  /** Identities of dropped finished receipts kept as a duplicate barrier
   *  (saved with the state, so it survives a restart): per tab and overall. */
  identities: number
  identitiesTotal: number
}
export const DEFAULT_WINDOW_LIMITS: WindowLimits = {
  open: 1000, openBytes: 16 * 1024 * 1024, retained: 8000, retainedBytes: 16 * 1024 * 1024, identities: 4096, identitiesTotal: 20000,
}

export type Receipt = SubmissionUpdate & { text?: string }
/** The composer draft a message was sent from, as the draft store held it at
 *  acceptance: its revision and a digest of its text and attachments. */
export interface DraftRef { revision: number; digest: string }
export type Address = Pick<import('./submission-state.js').Delivery, 'conversation' | 'engine' | 'cwd'>

/** Only routing fields can come from a page. Attempt and receipt state belong to the journal. */
export function submissionAddress(target: Address, supplied?: unknown): Address {
  if (supplied === undefined) {
    const { conversation, engine, cwd } = target
    return { conversation, engine, cwd }
  }
  const { conversationId, engine, cwd } = supplied as Record<string, unknown>
  if (typeof conversationId !== 'string' || conversationId.length > 1024 || typeof engine !== 'string' || !engine ||
      engine.length > 128 || typeof cwd !== 'string' || cwd.length > 32768) throw new Error('Invalid submission address')
  return { conversation: conversationId, engine, cwd }
}

export function sameChat(route: Address, target?: Address) {
  return route.conversation === target?.conversation && route.cwd === target.cwd
}

export function matches(route: Address, target: Address) {
  return sameChat(route, target) && route.engine === target.engine
}

export interface Held {
  delivery?: import('./submission-state.js').Delivery
  readonly tabId: string
  readonly id: string
  receipt: Receipt
  /** Set for a submission this host accepted (and persists); absent for a
   *  receipt it only observed. */
  readonly digest?: string
  readonly bytes: number
  readonly storedBytes: number
  /** The draft this accepted message was sent from (cleared with it). */
  readonly draft?: DraftRef
  /** What goes back into the input if it turns out never to have been sent:
   *  the composer's text and attachments, when they differ from the message. */
  readonly source?: SentDraft
  open: boolean
}
/** A composer draft as the ledger keeps it: attachments without previews. */
export interface SentDraft { text: string; attachments: Array<{ path: string; name: string; ext: string }> }

/** Nothing is on its way any more: settled by the engine, cancelled or
 *  refused, consumed or dropped from a terminal queue, or left uncertain
 *  (never sent again automatically). */
export function finished(receipt: Receipt): boolean {
  return receipt.committed === true || receipt.state === 'cancelled' || receipt.state === 'read' ||
    receipt.state === 'uncertain' || receipt.fallbackQueue?.consumed === true || receipt.fallbackQueue?.dismissed === true
}

/** Submissions indexed by tab and id, with an accept budget that counts only
 *  unfinished messages. */
export class SubmissionWindow {
  private tabs = new Map<string, Map<string, Held>>()
  // Most transcript batches arrive after every receipt has settled. Keep this
  // separate from the delivery budget: even a 'read' or uncertain receipt
  // can still be waiting for a row. A dismissed fallback can claim one too.
  private matching = new Map<string, Set<Held>>()
  private dropped = new Map<string, Map<string, Settled>>()
  /** Every dropped identity, oldest first, for the overall bound and saving. */
  private droppedOrder = new Map<string, Settled>()
  private finishedOrder = new Set<Held>()
  private openCount = 0
  private openBytes = 0
  private retainedBytes = 0

  constructor(private limits: WindowLimits = DEFAULT_WINDOW_LIMITS,
    private onEvictedUuid?: (tabId: string, uuid: string) => void) {}

  get(tabId: string, id: string): Held | undefined {
    return this.tabs.get(tabId)?.get(id)
  }

  /** This tab's receipts only, in arrival order. */
  of(tabId: string): Held[] {
    return [...this.tabs.get(tabId)?.values() ?? []]
  }

  *all(): Iterable<Held> {
    for (const tab of this.tabs.values()) yield* tab.values()
  }

  identity(tabId: string, id: string): string | undefined {
    return this.get(tabId, id)?.digest ?? this.settled(tabId, id)?.[2]
  }

  hasRoom(bytes: number): boolean {
    return this.openCount < this.limits.open && this.openBytes + bytes <= this.limits.openBytes
  }

  add(tabId: string, id: string, receipt: Receipt, digest?: string, bytes = 0, draft?: DraftRef, source?: SentDraft, delivery?: Held['delivery']): Held {
    const storedBytes = bytes + (source ? Buffer.byteLength(source.text) : 0)
    const held: Held = { delivery, tabId, id, receipt, digest, bytes, storedBytes, ...(draft ? { draft } : {}), ...(source ? { source } : {}), open: false }
    let tab = this.tabs.get(tabId)
    if (!tab) this.tabs.set(tabId, tab = new Map())
    tab.set(id, held)
    this.retainedBytes += storedBytes
    this.finishedOrder.add(held)
    this.update(held, receipt)
    return held
  }

  needsTranscript(tabId: string): boolean {
    return this.matching.has(tabId)
  }

  /** Only rows still waiting for evidence. Settlement can evict a different
   * receipt, so callers must finish scanning before publishing changes. */
  waitingForRows(tabId: string): ReadonlySet<Held> | undefined {
    return this.matching.get(tabId)
  }

  private stopMatching(held: Held): void {
    const pending = this.matching.get(held.tabId)
    if (pending?.delete(held) && !pending.size) this.matching.delete(held.tabId)
  }

  update(held: Held, receipt: Receipt): void {
    held.receipt = receipt
    if ((!receipt.committed && receipt.uuid) || unresolvedReceipt(receipt) ||
        (receipt.state === 'fallback' && receipt.fallbackQueue && !receipt.fallbackQueue.consumed)) {
      let pending = this.matching.get(held.tabId)
      if (!pending) this.matching.set(held.tabId, pending = new Set())
      pending.add(held)
    } else this.stopMatching(held)
    const open = !finished(receipt) || !!(held.digest && receipt.kept)
    if (open !== held.open) {
      held.open = open
      const sign = open ? 1 : -1
      this.openCount += sign
      this.openBytes += sign * held.storedBytes
      this.retainedBytes -= sign * held.storedBytes
      if (open) this.finishedOrder.delete(held)
      else this.finishedOrder.add(held)
    }
    this.evict()
  }

  /** A refused first acceptance leaves nothing behind. */
  remove(held: Held): void {
    if (this.tabs.get(held.tabId)?.get(held.id) !== held) return
    this.detach(held)
  }

  /** The draft can move. The original delivery address never moves with it. */
  returned(held: Held): void {
    if (this.get(held.tabId, held.id) !== held) return
    this.detach(held)
    this.remember({ ...held, receipt: { ...held.receipt, state: 'cancelled' } })
  }

  forgetTab(tabId: string, durable = false): void {
    for (const held of this.of(tabId)) { this.detach(held); if (durable) this.remember(held) }
    if (durable) return
    for (const id of this.dropped.get(tabId)?.keys() ?? []) this.droppedOrder.delete(droppedKey(tabId, id))
    this.dropped.delete(tabId)
  }

  settled(owner: string, id: string) { return this.dropped.get(owner)?.get(id) }
  droppedIdentities() { return [...this.droppedOrder.values()] }
  restoreDropped(identities: Iterable<Settled>): void {
    for (const entry of identities) if (!this.get(entry[0], entry[1])) this.drop(entry)
  }

  remember({ delivery, tabId, receipt, digest }: Pick<Held, 'delivery' | 'tabId' | 'receipt' | 'digest'>): void {
    if (!digest) return
    const key = delivery?.conversation ? deliveryKey(delivery) : tabId
    this.drop([key, receipt.id, digest, receipt.committed ? 'committed' : receipt.state === 'cancelled' ? 'cancelled' : 'uncertain'])
  }

  clear(): void {
    this.tabs.clear()
    this.matching.clear()
    this.dropped.clear()
    this.droppedOrder.clear()
    this.finishedOrder.clear()
    this.openCount = this.openBytes = this.retainedBytes = 0
  }

  private detach(held: Held): void {
    this.stopMatching(held)
    const tab = this.tabs.get(held.tabId)!
    tab.delete(held.id)
    if (!tab.size) this.tabs.delete(held.tabId)
    if (held.open) { this.openCount--; this.openBytes -= held.storedBytes }
    else { this.retainedBytes -= held.storedBytes; this.finishedOrder.delete(held) }
  }

  /** Oldest finished receipts leave memory first; their identity stays a
   *  duplicate barrier, bounded per tab. Unfinished ones are never dropped. */
  private evict(): void {
    while (this.finishedOrder.size > this.limits.retained || this.retainedBytes > this.limits.retainedBytes) {
      const oldest = this.finishedOrder.values().next().value as Held
      this.detach(oldest)
      if (oldest.receipt.uuid) this.onEvictedUuid?.(oldest.tabId, oldest.receipt.uuid)
      this.remember(oldest)
    }
  }

  private drop(entry: Settled): void {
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
