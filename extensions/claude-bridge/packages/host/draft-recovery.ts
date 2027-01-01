import { createHash } from 'node:crypto'
import type { ReturnKind } from '@kamin/bridge-submissions'

/** The draft commit precedes the ledger commit. Keep unacknowledged returns in
 * the same atomic record as its text, never in a renderer-supplied field. */
export interface DraftReturn { kind: ReturnKind; ids: readonly string[] }
export type Returned = (tabId: string) => ReturnMarker | undefined

/** What the person is told beside a recovered draft until it is sent, emptied or
 *  dismissed. `away`: its folder could not be reached when it was recovered.
 *  `folders`: the full paths `text` names, which a page may show by their names. */
export interface DraftNotice { text: string; away?: string; folders?: string[] }

export function readNotice(value: unknown): DraftNotice | undefined {
  const { text, away, folders } = (value ?? {}) as Partial<Record<keyof DraftNotice, unknown>>
  if (typeof text !== 'string' || !text) return
  const named = Array.isArray(folders) ? folders.filter(folder => typeof folder === 'string') : []
  return { text, ...(typeof away === 'string' && { away }), ...(named.length && { folders: named }) }
}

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

  /** They are not in the draft any more: the next start must not take them for returned. */
  without(ids: readonly string[]): ReturnMarker {
    const gone = new Set(ids.map(digest))
    return new ReturnMarker(new Map([...this.hashes].filter(([hash]) => !gone.has(hash))))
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
