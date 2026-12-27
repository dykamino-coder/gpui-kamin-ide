import { durable, Identities, observation, owner, proof, type Proof } from './submission-lifetime.js'
import type { DurableSubmission, Settled } from './submission-state.js'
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

export type Receipt = SubmissionUpdate & { text?: string; sessionId?: string }
/** The composer draft a message was sent from, as the draft store held it at
 *  acceptance: its revision and a digest of its text and attachments. */
export interface DraftRef { revision: number; digest: string }
export type Address = Pick<import('./submission-state.js').Delivery, 'chatKey' | 'conversation' | 'engine' | 'cwd'>

/** Only routing fields can come from a page. Attempt and receipt state belong to the journal. */
export function submissionAddress(target: Address, supplied?: unknown): Address {
  if (supplied === undefined) {
    return { conversation: target.conversation, engine: target.engine, cwd: target.cwd, ...(target.chatKey && { chatKey: target.chatKey }) }
  }
  const { conversationId, engine, cwd, chatKey } = supplied as Record<string, unknown>
  if (chatKey !== undefined && (typeof chatKey !== 'string' || !/^conversation-[a-f0-9-]{36}$/.test(chatKey))) throw new Error('Invalid chat key')
  if (typeof conversationId !== 'string' || conversationId.length > 1024 || typeof engine !== 'string' || !engine ||
      engine.length > 128 || typeof cwd !== 'string' || cwd.length > 32768) throw new Error('Invalid submission address')
  return { conversation: conversationId, engine, cwd, ...(typeof chatKey === 'string' && { chatKey }) }
}

export function matches(route: Address, target: Address) {
  return (route.chatKey ? route.chatKey === target.chatKey && (!route.conversation || route.conversation === target.conversation)
    : !!route.conversation && route.conversation === target.conversation && route.cwd === target.cwd) && route.engine === target.engine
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
  private history: Identities
  private inactive = new Set<DurableSubmission>()
  private finishedOrder = new Set<Held>()
  private openCount = 0
  private openBytes = 0
  private retainedBytes = 0

  constructor(private limits: WindowLimits = DEFAULT_WINDOW_LIMITS,
    private onEvictedUuid?: (tabId: string, uuid: string) => void) { this.history = new Identities(limits) }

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

  hasRoom(bytes: number, reserved = 0): boolean {
    return this.openCount + reserved < this.limits.open && this.openBytes + bytes <= this.limits.openBytes
  }

  add(tabId: string, id: string, receipt: Receipt): Held & { digest?: undefined }
  add(tabId: string, id: string, receipt: Receipt, digest: string, bytes?: number, draft?: DraftRef, source?: SentDraft, delivery?: Held['delivery']): Held
  add(tabId: string, id: string, receipt: Receipt, digest?: string, bytes = 0, draft?: DraftRef, source?: SentDraft, delivery?: Held['delivery']): Held {
    const storedBytes = bytes + (source ? Buffer.byteLength(source.text) : 0)
    const held: Held = { delivery, tabId, id, receipt, digest, bytes, storedBytes, ...(draft ? { draft } : {}), ...(source ? { source } : {}), open: false }
    const tab = this.tabs.get(tabId) ?? new Map<string, Held>()
    const prior = tab.get(id)
    if (prior && !observation(prior)) throw new Error('Submission is already owned')
    if (prior) this.remove(prior)
    this.tabs.set(tabId, tab)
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
    const open = held.delivery ? !proof(receipt) : !finished(receipt) || !!(held.digest && receipt.kept)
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

  /** Observations have no acceptance or durable identity of their own. */
  remove(held: Held & { digest?: undefined }): void {
    if (!held.digest && this.get(held.tabId, held.id) === held) this.unindex(held)
  }

  get parked(): ReadonlySet<DurableSubmission> { return this.inactive }

  /** The only transition that replaces a durable record with a bare identity. */
  private finish(row: Held | DurableSubmission, evidence: Proof): void {
    if ('open' in row) {
      if (this.get(row.tabId, row.id) !== row) return
      this.unindex(row)
    } else this.inactive.delete(row)
    if (row.digest) this.history.remember([owner(row), row.receipt.id, row.digest, evidence.outcome])
  }

  retire(row: Held | DurableSubmission): boolean {
    const evidence = proof(row.receipt)
    if (!evidence) return false
    this.finish(row, evidence)
    return true
  }

  park(row: Held | DurableSubmission): void {
    if (this.retire(row)) return
    if ('open' in row) {
      if (this.get(row.tabId, row.id) !== row) return
      this.unindex(row)
      if (!row.digest) return
      row = durable(row)
    }
    row.tabId = owner(row)
    this.inactive.add(row)
  }

  takeFor(owners: ReadonlyMap<string, string>, target: DurableSubmission[]) {
    for (const item of this.inactive) if (owners.has(item.tabId)) {
      target.push(item)
      this.inactive.delete(item)
    }
  }

  forgetTab(tabId: string, persistent = false): void {
    for (const h of this.of(tabId)) {
      if (persistent || h.delivery) this.park(h)
      else this.unindex(h)
    }
    if (!persistent) this.history.forget(tabId)
  }

  settled(tab: string, id: string) { return this.history.get(tab, id) }
  droppedIdentities() { return this.history.entries() }
  restoreDropped(identities: Iterable<Settled>): void {
    for (const entry of identities) if (!this.get(entry[0], entry[1])) this.history.remember(entry)
  }

  clear(persistent = false): void {
    for (const tab of this.tabs.keys()) this.forgetTab(tab, persistent)
    if (!persistent) this.history.clear()
  }

  private unindex(held: Held): void {
    this.stopMatching(held)
    const tab = this.tabs.get(held.tabId)!
    tab.delete(held.id)
    if (!tab.size) this.tabs.delete(held.tabId)
    if (held.open) { this.openCount--; this.openBytes -= held.storedBytes }
    else { this.retainedBytes -= held.storedBytes; this.finishedOrder.delete(held) }
  }

  private evict(): void {
    while (this.finishedOrder.size > this.limits.retained || this.retainedBytes > this.limits.retainedBytes) {
      const oldest = this.finishedOrder.values().next().value as Held
      if (oldest.receipt.uuid) this.onEvictedUuid?.(oldest.tabId, oldest.receipt.uuid)
      this.park(oldest)
    }
  }
}
