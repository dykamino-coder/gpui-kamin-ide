// Merges a batch of transcript rows into the rows a chat holds: repeated rows
// go, the parts of one answer join, and the result is in conversation order.
import { appendInOrder, insertInOrder, orderEntries, prependInOrder } from '../../session/order-entries.js'
import { FileReceiptIndex, rowKey } from '../../session/replay-keys.js'
import type { ChatRow } from '../chat-row.js'
import { answerIndex, carryAppended, carryInserted } from './answer-index.js'
import { joinAnswer } from './answer-rows.js'
import { holdStreamedProse } from './streamed-answer.js'

export interface MergedRows {
  rows: ChatRow[]
  /** The first held row that changed; Infinity when rows were only added after them. */
  from: number
  /** How many rows came before the held ones. */
  prepended: number
}

export interface SeenRows {
  uuids: Set<string>
  keys: Set<string>
}

export type RepeatedRow = 'uuid-dup' | 'pos-dup' | 'ord-dup'

/** Marks a row as held, or says by what it already is. */
function admit(e: ChatRow, seen: SeenRows): RepeatedRow | undefined {
  // uuid first; uuid-less rows by file position. `_ord` is re-tagged on every
  // server replay, so it is only the fallback for a row that has no position.
  if (e.uuid) {
    if (seen.uuids.has(e.uuid)) return 'uuid-dup'
    seen.uuids.add(e.uuid)
    return
  }
  const key = rowKey(e)
  if (key === undefined) return
  if (seen.keys.has(key)) return key.startsWith('p') ? 'pos-dup' : 'ord-dup'
  seen.keys.add(key)
}

/** The held rows with a batch of new ones. Undefined when it brings nothing new. `older`: the batch is a page
 *  from before the held rows. */
export function mergeRows(
  held: readonly ChatRow[],
  batch: readonly ChatRow[],
  { seen, older, onRepeat }: { seen: SeenRows; older: boolean; onRepeat: (reason: RepeatedRow, e: ChatRow) => void },
): MergedRows | undefined {
  let rows: ChatRow[] | undefined // a copy of the held rows, made for the first change
  const changing = () => (rows ??= held.slice())
  let from = Infinity
  // Several rows of a batch can carry one message id (the CLI writes a row per
  // content block): each joins the answer the previous one made.
  const added = new Map<string, number>()
  let receipts: FileReceiptIndex | undefined
  for (const e of batch) {
    const repeat = admit(e, seen)
    if (repeat) {
      // A message sent as a file comes again with its full text.
      const index = e.sentAsFile ? (receipts ??= new FileReceiptIndex()).take(rows ?? held, e) : undefined
      if (index === undefined) {
        onRepeat(repeat, e)
        continue
      }
      changing()[index] = e
      from = Math.min(from, index)
      continue
    }
    const next = changing()
    const msgId = e.type === 'assistant' ? e.message?.id : undefined
    // A streaming stub or a held answer to fold into, by the window's index.
    const target = msgId ? (added.get(msgId) ?? answerIndex(held).get(msgId)) : undefined
    if (target !== undefined) {
      if (target < held.length) from = Math.min(from, target)
      next[target] = holdStreamedProse(next[target]!, joinAnswer(next[target]!, e))
    } else next.push(e)
    if (msgId) added.set(msgId, target ?? next.length - 1)
  }
  return rows ? inOrder(held, rows, from, added, seen, older) : undefined
}

/** Batch-only ordering preserves file positions when complete, timestamp
 *  chronology for mixed legacy history, and parent-before-child edges. A
 *  continuation is checked against the window's order proof (suffix only);
 *  a separate positioned run can fill a gap. A fold or uncertain edge needs the full order. */
function inOrder(
  held: readonly ChatRow[], rows: ChatRow[], from: number,
  added: ReadonlyMap<string, number>, seen: SeenRows, older: boolean,
): MergedRows {
  if (from === Infinity) {
    const known = (uuid: string) => seen.uuids.has(uuid)
    if (older && prependInOrder(held, rows, known)) {
      carryInserted(held, rows, added, 0)
      return { rows, from: 0, prepended: rows.length - held.length }
    }
    if (appendInOrder(held, rows, known)) {
      carryAppended(held, rows, added)
      return { rows, from, prepended: 0 }
    }
    const at = insertInOrder(held, rows, known)
    if (at !== undefined) {
      carryInserted(held, rows, added, at)
      return { rows, from: at, prepended: 0 }
    }
  }
  const sorted = orderEntries(rows)
  // This batch already paid a pass over the window; index it now so the next
  // continuation does not.
  answerIndex(sorted)
  return { rows: sorted, from: sorted === rows ? from : 0, prepended: 0 }
}
