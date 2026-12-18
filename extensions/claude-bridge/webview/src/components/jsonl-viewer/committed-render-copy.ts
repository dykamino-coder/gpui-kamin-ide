import type { JsonlEntryData } from '../../types/jsonl'

// Canonical store records are immutable. Their render copies must keep the same
// identity across structural appends, otherwise row memoization cannot help.
// Weak keys release the copies when the owning tab/history is evicted.
export function committedCopy<T>(project: (entry: JsonlEntryData) => T) {
  const copies = new WeakMap<JsonlEntryData, T>()
  return (entry: JsonlEntryData): T => {
    if (entry.__streaming !== undefined) return project(entry)
    if (copies.has(entry)) return copies.get(entry)!
    const copy = project(entry)
    copies.set(entry, copy)
    return copy
  }
}

export function committedPair(project: (left: JsonlEntryData, right: JsonlEntryData) => JsonlEntryData) {
  const copies = new WeakMap<JsonlEntryData, WeakMap<JsonlEntryData, JsonlEntryData>>()
  return (left: JsonlEntryData, right: JsonlEntryData): JsonlEntryData => {
    if (left.__streaming !== undefined || right.__streaming !== undefined) return project(left, right)
    let following = copies.get(left)
    if (!following) { following = new WeakMap(); copies.set(left, following) }
    let copy = following.get(right)
    if (!copy) { copy = project(left, right); following.set(right, copy) }
    return copy
  }
}
