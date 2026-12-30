// Where each assistant answer (message.id) is in a window of rows. A batch of
// new answers looks each id up in O(1) instead of scanning the window per id.
// The index belongs to the exact array it describes; it moves to the next one
// when the rows keep their positions, and is rebuilt once otherwise.
import { carryOrder } from '../../session/order-entries.js'
import type { ChatRow } from '../chat-row.js'

type Rows = readonly ChatRow[]

const indexes = new WeakMap<Rows, Map<string, number>>()

/** Each answer's (last) position in `rows`. */
export function answerIndex(rows: Rows): Map<string, number> {
  let index = indexes.get(rows)
  if (!index) {
    index = new Map()
    for (let i = 0; i < rows.length; i++) {
      const e = rows[i]!
      const id = e.message?.id
      if (e.type === 'assistant' && id) index.set(id, i)
    }
    indexes.set(rows, index)
  }
  return index
}

/** One window owns an index: the next one updates it in place. */
function handOver(from: Rows, to: Rows, update?: (index: Map<string, number>) => void): void {
  const index = indexes.get(from)
  if (!index) return
  update?.(index)
  indexes.delete(from)
  indexes.set(to, index)
}

/** `to` keeps every row of `from` at its position: hand over what is known about it. */
export function carryWindow(from: Rows, to: Rows): void {
  carryOrder(from, to)
  handOver(from, to)
}

/** `to` is `from` with rows after it; `added` holds the new answers' positions. */
export function carryAppended(from: Rows, to: Rows, added: ReadonlyMap<string, number>): void {
  handOver(from, to, (index) => {
    for (const [id, i] of added) index.set(id, i)
  })
}

/** `to` is `from` with rows inserted at `at`; `added` holds the new answers' positions
 *  as if the rows had been added after it. */
export function carryInserted(from: Rows, to: Rows, added: ReadonlyMap<string, number>, at: number): void {
  handOver(from, to, (index) => {
    const offset = to.length - from.length
    // The index already holds the last position of every answer. Shift those
    // positions without opening messages on pages the reader already has.
    for (const [id, i] of index) if (i >= at) index.set(id, i + offset)
    for (const [id, i] of added) index.set(id, at + i - from.length)
  })
}

/** A streaming answer sorts last: it is found from the tail without an index. */
export function findByMsgIdFromTail(rows: Rows, msgId: string): number {
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i]!.message?.id === msgId) return i
  return -1
}
