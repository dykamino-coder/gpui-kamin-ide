// Reading single lines of a unified log for its index (log-index.ts).

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'

export interface LineRange {
  offset: number
  end: number
}
export interface Recovered {
  shown: string
  matched: number
}

/** A row just appended to the log. */
export interface AppendedRow extends LineRange {
  entry: JsonlEntry
}
export interface Appended {
  rows: readonly AppendedRow[]
  recovered: ReadonlyMap<string, Recovered>
  /** The last row as written. */
  lastLine: Buffer
}

/** Bytes of a long line that enter its hash, from each end. */
const MARK_BYTES = 32 * 1024

export function withLog<T>(log: string, use: (fd: number, stat: fs.Stats) => T): T {
  const fd = fs.openSync(log, 'r')
  try {
    return use(fd, fs.fstatSync(fd))
  } finally {
    fs.closeSync(fd)
  }
}

export function readRange(fd: number, from: number, to: number): Buffer {
  const buf = Buffer.allocUnsafe(Math.max(0, to - from))
  let read = 0
  while (read < buf.length) {
    const n = fs.readSync(fd, buf, read, buf.length - read, from + read)
    if (n === 0) break
    read += n
  }
  return buf.subarray(0, read)
}

/** Hash of a line of `length` bytes: of both its ends when it is long. */
function hashOf(length: number, bytes: (from: number, to: number) => Buffer): string {
  const hash = createHash('sha1').update(bytes(0, Math.min(length, MARK_BYTES)))
  if (length > MARK_BYTES) hash.update(bytes(Math.max(MARK_BYTES, length - MARK_BYTES), length))
  return hash.digest('base64')
}

/** The line at [from, to) of a log. */
export const markOf = (fd: number, from: number, to: number) =>
  hashOf(to - from, (start, end) => readRange(fd, from + start, from + end))
/** The same for a line just written, its newline included. */
export const markOfLine = (line: Buffer) => hashOf(line.length, (start, end) => line.subarray(start, end))

/** Where the line that ends at `end` starts in `buf`. */
export const lineStart = (buf: Buffer, end: number) => (end < 2 ? 0 : buf.lastIndexOf(10, end - 2) + 1)

/** What a row says about the answer Bridge recovered for its message. */
export function foldRecovered(entry: JsonlEntry, before: Recovered | undefined): Recovered | undefined {
  const state = entry.bridgeRecovery ? { shown: entry.bridgeRecovery.shownText, matched: 0 } : before
  if (!state || entry.bridgeRecoveryMatched === undefined) return state
  return { ...state, matched: Math.max(state.matched, entry.bridgeRecoveryMatched) }
}

/** What the rows of one message, all in the log, say about it. */
export function recoveredIn(fd: number, rows: readonly LineRange[]): Recovered | undefined {
  let state: Recovered | undefined
  for (const { offset, end } of rows)
    state = foldRecovered(JSON.parse(readRange(fd, offset, end).toString('utf8')) as JsonlEntry, state)
  return state
}
