import type { SubmissionUpdate } from '../../webview/shared/submission-queue.js'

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
  /** Identities of dropped finished receipts kept per tab as a duplicate barrier. */
  identities: number
}
export const DEFAULT_WINDOW_LIMITS: WindowLimits = {
  open: 1000, openBytes: 16 * 1024 * 1024, retained: 8000, retainedBytes: 16 * 1024 * 1024, identities: 4096,
}

export type Receipt = SubmissionUpdate & { text?: string }
export interface Held {
  readonly tabId: string
  readonly id: string
  receipt: Receipt
  /** Set for a submission this host accepted (and persists); absent for a
   *  receipt it only observed. */
  readonly digest?: string
  readonly bytes: number
  open: boolean
}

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
  private dropped = new Map<string, Map<string, string>>()
  private finishedOrder = new Set<Held>()
  private openCount = 0
  private openBytes = 0
  private retainedBytes = 0

  constructor(private limits: WindowLimits = DEFAULT_WINDOW_LIMITS) {}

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

  /** The digest an id was accepted with, while it is still a duplicate barrier. */
  identity(tabId: string, id: string): string | undefined {
    return this.get(tabId, id)?.digest ?? this.dropped.get(tabId)?.get(id)
  }

  hasRoom(bytes: number): boolean {
    return this.openCount < this.limits.open && this.openBytes + bytes <= this.limits.openBytes
  }

  add(tabId: string, id: string, receipt: Receipt, digest?: string, bytes = 0): Held {
    const held: Held = { tabId, id, receipt, digest, bytes, open: false }
    let tab = this.tabs.get(tabId)
    if (!tab) this.tabs.set(tabId, tab = new Map())
    tab.set(id, held)
    this.retainedBytes += bytes
    this.finishedOrder.add(held)
    this.update(held, receipt)
    return held
  }

  update(held: Held, receipt: Receipt): void {
    held.receipt = receipt
    const open = !finished(receipt)
    if (open !== held.open) {
      held.open = open
      const sign = open ? 1 : -1
      this.openCount += sign
      this.openBytes += sign * held.bytes
      this.retainedBytes -= sign * held.bytes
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

  forgetTab(tabId: string): void {
    for (const held of this.of(tabId)) this.detach(held)
    this.tabs.delete(tabId)
    this.dropped.delete(tabId)
  }

  clear(): void {
    this.tabs.clear()
    this.dropped.clear()
    this.finishedOrder.clear()
    this.openCount = this.openBytes = this.retainedBytes = 0
  }

  private detach(held: Held): void {
    const tab = this.tabs.get(held.tabId)!
    tab.delete(held.id)
    if (!tab.size) this.tabs.delete(held.tabId)
    if (held.open) { this.openCount--; this.openBytes -= held.bytes }
    else { this.retainedBytes -= held.bytes; this.finishedOrder.delete(held) }
  }

  /** Oldest finished receipts leave memory first; their identity stays a
   *  duplicate barrier, bounded per tab. Unfinished ones are never dropped. */
  private evict(): void {
    while (this.finishedOrder.size > this.limits.retained || this.retainedBytes > this.limits.retainedBytes) {
      const oldest = this.finishedOrder.values().next().value as Held
      this.detach(oldest)
      if (!oldest.digest) continue
      let ids = this.dropped.get(oldest.tabId)
      if (!ids) this.dropped.set(oldest.tabId, ids = new Map())
      ids.set(oldest.id, oldest.digest)
      if (ids.size > this.limits.identities) ids.delete(ids.keys().next().value as string)
    }
  }
}
