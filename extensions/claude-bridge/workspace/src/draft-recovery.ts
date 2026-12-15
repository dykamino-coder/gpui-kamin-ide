import { createHash } from 'node:crypto'
import type { SubmissionUpdate } from '../../server/packages/submission-contract/index.js'

/** The draft commit precedes the ledger commit. Keep unacknowledged returns in
 * the same atomic record as its text, never in a renderer-supplied field. */
export type ReturnKind = 'refusal' | 'queue'
export interface DraftReturn { kind: ReturnKind; ids: readonly string[] }
export type Returned = (tabId: string) => ReturnMarker | undefined
const digest = (id: string) => createHash('sha256').update(id).digest('base64url')

export class ReturnMarker {
  private constructor(private readonly hashes: Map<string, ReturnKind>) {}

  static from(batch: DraftReturn, previous?: ReturnMarker): ReturnMarker {
    if (!batch.ids.length || batch.ids.length > 1000) throw new Error('Invalid draft return batch')
    const hashes = new Map(previous?.hashes)
    for (const id of batch.ids) hashes.set(digest(id), batch.kind)
    if (hashes.size > 1000) throw new Error('Too many returns awaiting journal storage')
    return new ReturnMarker(hashes)
  }

  static read(value: unknown): ReturnMarker | undefined {
    if (value === undefined) return
    // Older drafts stored a single batch.
    const batches = Array.isArray(value) ? value : [value]
    if (!batches.length || batches.length > 2) throw new Error('Invalid draft return marker')
    const hashes = new Map<string, ReturnKind>()
    for (const entry of batches) {
      if (!entry || !['refusal', 'queue'].includes(entry.kind) || !Array.isArray(entry.ids) ||
          !entry.ids.length || entry.ids.length + hashes.size > 1000) throw new Error('Invalid draft return batch')
      for (const id of entry.ids) {
        if (typeof id !== 'string' || !/^[\w-]{43}$/.test(id) || hashes.has(id)) throw new Error('Invalid return id')
        hashes.set(id, entry.kind)
      }
    }
    return new ReturnMarker(hashes)
  }

  lookup(id: string): ReturnKind | undefined {
    return this.hashes.size ? this.hashes.get(digest(id)) : undefined
  }

  acknowledge(): void { this.hashes.clear() }

  toJSON(): DraftReturn[] | undefined {
    if (!this.hashes.size) return
    const groups: Record<ReturnKind, string[]> = { refusal: [], queue: [] }
    for (const [hash, kind] of this.hashes) groups[kind].push(hash)
    return (['refusal', 'queue'] as const).filter(kind => groups[kind].length).map(kind => ({ kind, ids: groups[kind] }))
  }
}

/** Drop hashes on the next draft edit only after the corresponding ledger
 * write succeeds. Repeated failures retain one merged marker per chat. */
export class PendingReturns extends Map<string, ReturnMarker> {
  constructor(private readonly read?: Returned) { super() }

  track(tabId: string): ReturnMarker | undefined {
    const marker = this.read?.(tabId)
    if (marker) this.set(tabId, marker)
    return marker
  }

  saved(): void {
    for (const marker of this.values()) marker.acknowledge()
    this.clear()
  }
}

/** A terminal fallback may still reach the CLI. Dismiss its queue row
 * without ever claiming that the engine cancelled it. */
export function reconcileReturn(receipt: SubmissionUpdate, kind: ReturnKind | undefined): void {
  if (!kind || receipt.committed) return
  if (kind === 'queue') {
    if (receipt.fallbackQueue) receipt.fallbackQueue = { ...receipt.fallbackQueue, dismissed: true }
  } else {
    receipt.state = 'cancelled'
    receipt.rejected = true
    receipt.kept = null
  }
}
