import type { JsonlEntryData } from '../types/jsonl'
import { carryOrder } from '@kamin/bridge-client/session/order-entries'

// Assistant message.id → its (last) position, kept with the exact window array
// it indexes. A batch of new answers looks each id up in O(1) instead of
// scanning the window per id; the index moves to the next window when the rows
// keep their positions, and is rebuilt once otherwise.
export const assistantIndex = new WeakMap<readonly JsonlEntryData[], Map<string, number>>()
export function assistantIdsOf(entries: readonly JsonlEntryData[]): Map<string, number> {
  let index = assistantIndex.get(entries)
  if (!index) {
    index = new Map()
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i]!
      const id = e.message?.id
      if (e.type === 'assistant' && id) index.set(id, i)
    }
    assistantIndex.set(entries, index)
  }
  return index
}
/** `to` keeps every row of `from` at its position: hand over what is known about it. */
export function carryWindow(from: readonly JsonlEntryData[], to: readonly JsonlEntryData[]): void {
  carryOrder(from, to)
  const index = assistantIndex.get(from)
  if (!index) return
  assistantIndex.delete(from) // one window owns an index: it is updated in place
  assistantIndex.set(to, index)
}

export function findByMsgIdFromTail(entries: JsonlEntryData[], msgId: string): number {
  for (let i = entries.length - 1; i >= 0; i--) if (entries[i]!.message?.id === msgId) return i
  return -1
}

