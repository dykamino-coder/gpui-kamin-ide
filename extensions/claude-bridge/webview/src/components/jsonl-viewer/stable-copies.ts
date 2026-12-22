// The grouping passes build render copies of store rows: a message fused from
// several records, a tool burst, prose split from its tools. Store rows never
// change once committed, so a copy of the same rows is the same copy. Keeping
// its identity lets later passes see that a finished turn is unchanged.
// Weak keys drop the copies together with the rows they came from.

import type { JsonlEntryData } from '../../types/jsonl'

export function sameRows(a: readonly JsonlEntryData[], b: readonly JsonlEntryData[]): boolean {
  return a.length === b.length && a.every((row, i) => row === b[i])
}

/** `make`, answered from memory for a committed row. */
export function stableCopy<T>(make: (row: JsonlEntryData) => T): (row: JsonlEntryData) => T {
  const copies = new WeakMap<JsonlEntryData, { copy: T }>()
  return (row) => {
    if (row.__streaming !== undefined) return make(row)
    let kept = copies.get(row)
    if (!kept) copies.set(row, (kept = { copy: make(row) }))
    return kept.copy
  }
}

/** The same for a copy made of two rows. */
export function stablePair(make: (left: JsonlEntryData, right: JsonlEntryData) => JsonlEntryData): typeof make {
  const copies = new WeakMap<JsonlEntryData, WeakMap<JsonlEntryData, JsonlEntryData>>()
  return (left, right) => {
    if (left.__streaming !== undefined || right.__streaming !== undefined) return make(left, right)
    let following = copies.get(left)
    if (!following) copies.set(left, (following = new WeakMap()))
    let copy = following.get(right)
    if (!copy) following.set(right, (copy = make(left, right)))
    return copy
  }
}

const bursts = new WeakMap<JsonlEntryData, JsonlEntryData>()

/** The tool burst made last time, while it has the same members. */
export function stableBurst(burst: JsonlEntryData): JsonlEntryData {
  const rows = burst._groupEntries!
  const kept = bursts.get(rows[0]!)
  if (kept && kept.uuid === burst.uuid && sameRows(kept._groupEntries!, rows)) return kept
  bursts.set(rows[0]!, burst)
  return burst
}