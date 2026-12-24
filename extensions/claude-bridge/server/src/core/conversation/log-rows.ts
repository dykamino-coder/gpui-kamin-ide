// The conversation journal read row by row, in turns (utils/long-work.ts): a
// chat of hundreds of megabytes is gone through while the server answers the
// other chats, and only what the reader keeps stays in memory.

import fsp from 'node:fs/promises'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { readJsonlLines } from '../pty/jsonl-lines'
import { validateRange, type LogItem } from './unified-log'

export type LogRows = AsyncIterable<LogItem>

/** Rows from byte `from` on, up to `to` or the size the file has now. A last
 *  line without its end is left out. */
export async function* logRows(file: string, from = 0, to = Infinity): AsyncGenerator<LogItem> {
  validateRange(from, to, true)
  const available = (await fsp.stat(file)).size
  if (from > available || (Number.isFinite(to) && to > available))
    throw new Error('Conversation journal no longer contains the requested range')
  const end = Math.min(available, to)
  let read = 0
  const lines = readJsonlLines(file, { start: from, end, onChunk: (bytes) => void (read += bytes.length) })
  for await (const line of lines)
    if (line.terminated) yield { entry: JSON.parse(line.text) as JsonlEntry, offset: line.start, end: line.end }
  if (read < end - from) throw new Error(`Conversation journal ended before byte ${end}`)
}

/** The rows of `[from, to)` that are in none of `ranges`, which are not read.
 *  Callers use complete-line bounds and still apply whole-turn and
 *  native-identity filtering. */
export async function* logRowsOutside(
  file: string,
  from: number,
  to: number,
  ranges: readonly { from: number; to: number }[],
): AsyncGenerator<LogItem> {
  validateRange(from, to)
  for (const range of ranges) validateRange(range.from, range.to)
  const { size } = await fsp.stat(file)
  if (from > size || to > size) throw new Error('Conversation journal no longer contains the requested range')
  let at = from
  for (const range of [...ranges].sort((a, b) => a.from - b.from)) {
    if (range.to <= at || range.from >= to) continue
    if (range.from > at) yield* logRows(file, at, Math.min(range.from, to))
    at = Math.max(at, range.to)
  }
  if (at < to) yield* logRows(file, at, to)
}

export async function allRows(rows: LogRows): Promise<LogItem[]> {
  const out: LogItem[] = []
  for await (const row of rows) out.push(row)
  return out
}
