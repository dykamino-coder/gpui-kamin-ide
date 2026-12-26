// The end of a conversation can be sent again to a page that holds more of it.
import { uuidsOf } from './order-entries.js'

type Row = Parameters<typeof uuidsOf>[0]

/** The held rows from before `tail`, the end of the same conversation. None when
 *  the two do not meet: rows between them are missing, or it is another one. */
export function heldBefore<T extends Row>(held: readonly T[], tail: readonly Row[]): T[] {
  const sent = new Set(tail.flatMap(uuidsOf))
  const at = held.findIndex((row) => uuidsOf(row).some((id) => sent.has(id)))
  if (at < 0) return []
  // The tail can begin inside an answer whose first parts only the page has.
  const begun = uuidsOf(held[at]!).some((id) => !sent.has(id))
  return held.slice(0, begun ? at + 1 : at)
}
