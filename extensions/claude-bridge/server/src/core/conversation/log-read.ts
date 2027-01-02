// Reading a conversation log (unified-log.ts) or an engine's own journal by bytes:
// its rows, its last row and where its whole lines end.

import fs from 'node:fs'
import { finalRecord } from './journal-record'
import { readIfPresent } from '../utils/file-state'
import * as accounting from '@kamin/bridge-contracts/engine-accounting'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { readRange, withLog } from './log-lines'

import type { UploadManifest } from './upload-manifest'

export interface LogItem {
  uploads?: UploadManifest
  entry: JsonlEntry
  /** Byte offset of the entry's line; `end` = where the next line starts. */
  offset: number
  end: number
}

/** Rows that hang on the chain but never parent the next entry: sub-agent side
 *  chains, usage records (`system/api_usage`) and engine-reported cost. */
export function offChain(e: { isSidechain?: unknown; type?: unknown; subtype?: unknown }): boolean {
  return (
    Boolean(e.isSidechain) ||
    (e.type === 'system' &&
      (e.subtype === accounting.ENGINE_USAGE_SUBTYPE ||
        e.subtype === accounting.ENGINE_COST_SUBTYPE ||
        e.subtype === accounting.ENGINE_CONTEXT_SUBTYPE ||
        e.subtype === 'codex_turn_request'))
  )
}

/** Bytes read per step by the whole-log scans below: they run on the server's
 *  event loop, so neither holds the log in memory as one string. */
const SCAN_CHUNK = 1024 * 1024

/** Lines of `file` from the end backwards, read in chunks; stops when `visit`
 *  returns true. */
export function visitLinesBackwards(
  file: string,
  visit: (line: string) => boolean,
  strict = false,
  through = Infinity,
): void {
  try {
    withLog(file, (fd, { size }) => {
      if (Number.isFinite(through) && through > size) throw new Error('Native journal changed before switch')
      scanBackwards(fd, Math.min(size, through), visit)
    })
  } catch (error) {
    if (strict || (error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error
  }
}

/** A line can span many chunks (a picture is one of several megabytes): its parts
 *  wait in a list and are joined once, when its beginning is read. */
export function scanBackwards(fd: number, size: number, visit: (line: string) => boolean): void {
  let pos = size
  let parts: Buffer[] = []
  const joined = (first: Buffer): string => {
    const line = parts.length ? Buffer.concat([first, ...parts.reverse()]) : first
    parts = []
    return line.toString('utf8')
  }
  const buf = Buffer.allocUnsafe(SCAN_CHUNK)
  while (pos > 0) {
    const len = Math.min(SCAN_CHUNK, pos)
    pos -= len
    let read = 0
    while (read < len) {
      const n = fs.readSync(fd, buf, read, len - read, pos + read)
      if (!n) throw new Error('Conversation journal ended during parent lookup')
      read += n
    }
    const data = buf.subarray(0, len)
    let end = len
    for (let nl = data.lastIndexOf(10, end - 1); nl !== -1; nl = data.lastIndexOf(10, end - 1)) {
      if (visit(joined(data.subarray(nl + 1, end)))) return
      end = nl
      if (end === 0) break
    }
    if (end) parts.push(Buffer.from(data.subarray(0, end)))
  }
  if (parts.length) visit(joined(Buffer.alloc(0)))
}

/** Last main-chain uuid in a transcript file (side chains and usage rows
 *  skipped), read from the end. */
export function lastUuidIn(file: string, through = Infinity): string | null {
  let found: string | null = null
  visitLinesBackwards(file, (line) => (found = parentIn(line)) !== null, Number.isFinite(through), through)
  return found
}

function lastParent(fd: number, size: number): string | null {
  let found: string | null = null
  scanBackwards(fd, size, (line) => (found = parentIn(line)) !== null)
  return found
}

function parentIn(line: string): string | null {
  if (!line.trim()) return null
  try {
    const e = JSON.parse(line) as { uuid?: unknown; isSidechain?: unknown; type?: unknown; subtype?: unknown }
    return typeof e.uuid === 'string' && e.uuid && !offChain(e) ? e.uuid : null
  } catch {
    return null // a torn line
  }
}

/** Complete a whole final object. A partial write is discarded and
 *  replayed by the pump from the last committed manifest position. */
export function cutTornTail(file: string): { last: string | null; size: number } {
  const fd = readIfPresent(() => fs.openSync(file, 'r+'))
  if (fd === undefined) return { last: null, size: 0 }
  try {
    const size = fs.fstatSync(fd).size
    const keep = wholeLinesEndOf(fd, size)
    if (keep < size) {
      const tail = readRange(fd, keep, size)
      if (tail.length !== size - keep || fs.fstatSync(fd).size !== size)
        throw new Error('Journal changed during repair')
      if (finalRecord(tail)) {
        if (fs.writeSync(fd, '\n', size) !== 1) throw new Error('Cannot terminate journal record')
        return { last: lastParent(fd, size + 1), size: size + 1 }
      }
      fs.ftruncateSync(fd, keep)
    }
    const last = lastParent(fd, keep)
    return { last, size: keep }
  } finally {
    fs.closeSync(fd)
  }
}

/** Entries of a log from byte `from` on, each with its own byte range. Only
 *  that part of the file is read. */
export function readLogEntries(file: string, from = 0, to = Infinity): LogItem[] {
  validateRange(from, to, true)
  const buf = withLog(file, (fd, { size }) => {
    if (from > size || (Number.isFinite(to) && to > size))
      throw new Error('Conversation journal no longer contains the requested range')
    const end = Math.min(size, to)
    const bytes = readRange(fd, from, end)
    if (bytes.length < end - from) throw new Error(`Conversation journal ended before byte ${end}`)
    return bytes
  })
  const out: LogItem[] = []
  let pos = 0
  while (pos < buf.length) {
    const nl = buf.indexOf(0x0a, pos)
    if (nl < 0) break // torn last line
    const line = buf.subarray(pos, nl).toString('utf8')
    if (line.trim()) {
      out.push({ entry: JSON.parse(line) as JsonlEntry, offset: from + pos, end: from + nl + 1 })
    }
    pos = nl + 1
  }
  return out
}

export function validateRange(from: number, to: number, openEnd = false): void {
  if (
    !Number.isSafeInteger(from) ||
    from < 0 ||
    (!(openEnd && to === Infinity) && (!Number.isSafeInteger(to) || to < from))
  )
    throw new Error('Invalid conversation journal byte range')
}

/** Number of lines that end before byte `offset` (the line number there). */
export function lineCountBefore(file: string, offset: number): number {
  let count = 0
  if (offset === 0) return 0
  withLog(file, (fd) => {
    const buf = Buffer.allocUnsafe(SCAN_CHUNK)
    for (let pos = 0; pos < offset;) {
      const n = fs.readSync(fd, buf, 0, Math.min(SCAN_CHUNK, offset - pos), pos)
      if (n === 0) throw new Error('Conversation journal ended while counting lines')
      for (let i = buf.indexOf(10, 0); i !== -1 && i < n; i = buf.indexOf(10, i + 1)) count++
      pos += n
    }
  })
  return count
}

/** Where the first line that begins after byte `at` starts. */
export function nextLineStart(file: string, at: number): number {
  const fd = fs.openSync(file, 'r')
  try {
    const buf = Buffer.allocUnsafe(64 * 1024)
    for (let pos = at; ;) {
      const read = fs.readSync(fd, buf, 0, buf.length, pos)
      if (!read) return pos
      const end = buf.subarray(0, read).indexOf(10)
      if (end >= 0) return pos + end + 1
      pos += read
    }
  } finally {
    fs.closeSync(fd)
  }
}

/** Byte where the whole lines of `file` end (a torn last line excluded); 0
 *  when there is no file. A position a reader of the file has reached. */
export function wholeLinesEnd(file: string, required = false): number {
  try {
    return withLog(file, (fd) => wholeLinesEndOf(fd))
  } catch (error) {
    if (!required && (error as NodeJS.ErrnoException).code === 'ENOENT') return 0
    throw error
  }
}

/** The same for an open file, or for its first `size` bytes: the start of the
 *  line that holds byte `size`. */
export function wholeLinesEndOf(fd: number, size = fs.fstatSync(fd).size): number {
  if (size === 0) return 0
  // A complete journal ends in LF. Only an unfinished record needs a backward scan.
  let buf = Buffer.allocUnsafe(1)
  for (let pos = size; pos > 0;) {
    const len = Math.min(buf.length, pos)
    pos -= len
    let read = 0
    while (read < len) {
      const n = fs.readSync(fd, buf, read, len - read, pos + read)
      if (!n) throw new Error('Conversation journal changed during final boundary read')
      read += n
    }
    const nl = buf.subarray(0, len).lastIndexOf(10)
    if (nl !== -1) return pos + nl + 1
    if (buf.length === 1 && pos > 0) buf = Buffer.allocUnsafe(Math.min(64 * 1024, pos))
  }
  return 0
}
