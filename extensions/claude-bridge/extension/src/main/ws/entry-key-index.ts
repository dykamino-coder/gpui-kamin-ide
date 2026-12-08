// The identity of a transcript record in a host cache: its source position, else
// its uuid; a record with neither cannot be matched and is always kept.
export type EntryKey = number | string

export function entryKey(entry: unknown): EntryKey | undefined {
  const row = entry as { _pos?: number; uuid?: string } | null
  return row?._pos ?? row?.uuid
}

/** Appends to a cache only the records it does not hold yet. The key set lives
 *  between batches, so a batch costs its own size; it is rebuilt from the cache
 *  only when the cache changed outside this index (trimmed, cleared, replaced),
 *  which shows as a different array or length. */
export class EntryKeyIndex {
  private of: readonly unknown[] | null = null
  private length = 0
  private keys = new Set<EntryKey>()
  /** How many times the key set was rebuilt from a cache (for tests). */
  rebuilds = 0

  appendNew<T>(cache: T[], entries: readonly T[]): T[] {
    if (this.of !== cache || this.length !== cache.length) {
      this.keys = new Set()
      for (const row of cache) {
        const key = entryKey(row)
        if (key !== undefined) this.keys.add(key)
      }
      this.of = cache
      this.rebuilds++
    }
    const added: T[] = []
    for (const row of entries) {
      const key = entryKey(row)
      if (key !== undefined) {
        if (this.keys.has(key)) continue
        this.keys.add(key)
      }
      added.push(row)
    }
    // Not push(...added): a large batch would exceed V8's argument limit.
    for (const row of added) cache.push(row)
    this.length = cache.length
    return added
  }

  reset(): void {
    this.of = null
    this.length = 0
    this.keys = new Set()
  }
}
