import { isChatStoredEntry } from '../session/chat-stored-entries.js'
import { cacheReorderIfNeeded } from '../session/jsonl-cache-order.js'

export const TRANSCRIPT_ROWS = 20_000
/** Trim in blocks: at the cap every arriving batch would otherwise trim again. */
export const TRANSCRIPT_ROWS_SLACK = 1_000

type Row = { _ord?: number; _pos?: number; type?: unknown; subtype?: unknown }

/** Lets go of the oldest records until `cached` holds at most `rows` of them and
 *  `bytes`; returns the ones let go. Oldest by FILE order, not by arrival: a
 *  replay brings the current dialog first, at the front of the array.
 *
 *  Bookkeeping records go first: the chat never reads them. The newest answer
 *  or engine switch and all that follows it stay, whatever their size: they
 *  say which model the chat is on. */
export function trimJsonlCache<T extends Row>(
  cached: T[],
  rows = cached.length - TRANSCRIPT_ROWS < TRANSCRIPT_ROWS_SLACK ? Infinity : TRANSCRIPT_ROWS,
  bytes = Infinity,
  sizeOf: (row: T) => number = () => 0,
): Set<T> {
  const dropped = new Set<T>()
  let held = bytes === Infinity ? 0 : cached.reduce((sum, row) => sum + sizeOf(row), 0)
  const over = () => cached.length - dropped.size > rows || held > bytes
  if (!over()) return dropped
  const order = cacheReorderIfNeeded(cached)
  const at = (i: number) => cached[order?.[i] ?? i]!
  let newest = cached.length - 1
  while (newest >= 0 && at(newest).type !== 'assistant' && at(newest).subtype !== 'engine_switch') newest--
  if (newest < 0) newest = cached.length - 1
  for (const chatToo of [false, true]) {
    const end = chatToo ? newest : cached.length - 1
    for (let i = 0; i < end && over(); i++) {
      const row = at(i)
      if (dropped.has(row) || (!chatToo && isChatStoredEntry(row))) continue
      dropped.add(row)
      held -= sizeOf(row)
    }
  }
  let kept = 0
  for (const row of cached) if (!dropped.has(row)) cached[kept++] = row
  cached.length = kept
  return dropped
}
