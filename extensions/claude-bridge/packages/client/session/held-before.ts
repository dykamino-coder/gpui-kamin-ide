// The end of a conversation can be sent again to a page that holds more of it.
import { uuidsOf } from './order-entries.js'

type Row = Parameters<typeof uuidsOf>[0] & { type?: string | undefined; _posEnd?: number | undefined }

/** What names a row on every delivery. One without an id (a mode, a queue
 *  operation) is named by its place in the file: a chat can end with hundreds. */
function namesOf(row: Row): string[] {
  const ids = uuidsOf(row)
  if (ids.length || typeof row._pos !== 'number') return ids
  return [`${row.type}@${row._pos}-${row._posEnd}`]
}

/** The held rows from before `tail`, the end of the same conversation. None when
 *  the two do not meet: rows between them are missing, or it is another one. */
export function heldBefore<T extends Row>(held: readonly T[], tail: readonly Row[]): T[] {
  const sent = new Set(tail.flatMap(namesOf))
  const at = held.findIndex((row) => namesOf(row).some((name) => sent.has(name)))
  if (at < 0) return []
  // The tail can begin inside an answer whose first parts only the page has.
  const begun = namesOf(held[at]!).some((name) => !sent.has(name))
  return held.slice(0, begun ? at + 1 : at)
}
