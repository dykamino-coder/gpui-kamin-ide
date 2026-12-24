// The conversation log of a chat that changed its model before it changed its
// engine. Claude's transcript is its own file, so Bridge keeps those switches
// beside it with the byte they follow (switch-record.ts). The first engine
// switch writes them into the log, which moves every row behind them.

import fs from 'node:fs'
import path from 'node:path'
import { copyBoundedSync } from '../utils/bounded-copy'
import { readSingleEngineSwitches, type SingleEngineSwitchRecord } from './switch-record'
import { readLogEntries, wholeLinesEndOf, type LogItem } from './unified-log'

const COPY_CHUNK = 64 * 1024

/** The switches recorded beside `switchesSource`, each at a line start of `file`.
 *  A repair before a resume rewrites the transcript's tail, and what it removes
 *  moves the later rows: a mark that then points into a row goes before it. */
function switchesIn(file: string, switchesSource: string): SingleEngineSwitchRecord[] {
  const switches = readSingleEngineSwitches(switchesSource)
  if (!switches.length || !fs.existsSync(file)) return switches
  const fd = fs.openSync(file, 'r')
  try {
    const size = fs.fstatSync(fd).size
    return switches.map((s) => ({ ...s, afterByte: wholeLinesEndOf(fd, Math.min(s.afterByte, size)) }))
  } finally {
    fs.closeSync(fd)
  }
}

/** What the first engine switch wrote into the log between the transcript's rows. */
export type InsertedSwitches = readonly { at: number; bytes: number }[]

/** Where byte `pos` of the transcript is in the log that took `inserted`. */
export const positionInLog = (inserted: InsertedSwitches, pos: number): number =>
  inserted.reduce((moved, { at, bytes }) => (at <= pos ? moved + bytes : moved), pos)

/** Read a transcript with any single-engine sidecar switches interleaved at their
 *  exact byte boundaries (offsets stay native-file offsets for cursor math). */
export function readLogEntriesWithSwitches(
  file: string,
  from = 0,
  to = Infinity,
  switchesSource: string = file,
): LogItem[] {
  const base = readLogEntries(file, from, to)
  const switches = switchesIn(file, switchesSource).filter((s) => s.afterByte >= from && s.afterByte <= to)
  if (switches.length === 0) return base
  const out: LogItem[] = []
  let idx = 0
  for (const item of base) {
    while (idx < switches.length && switches[idx]!.afterByte <= item.offset) {
      const sw = switches[idx++]!
      out.push({ entry: sw.entry, offset: sw.afterByte, end: sw.afterByte })
    }
    out.push(item)
  }
  while (idx < switches.length) {
    const sw = switches[idx++]!
    out.push({ entry: sw.entry, offset: sw.afterByte, end: sw.afterByte })
  }
  return out
}

function copyRange(srcFd: number, dstFd: number, from: number, to: number, buf: Buffer): void {
  let pos = from
  while (pos < to) {
    const len = Math.min(buf.length, to - pos)
    const n = fs.readSync(srcFd, buf, 0, len, pos)
    if (n <= 0) throw new Error('Chat transcript shrank while it was copied')
    let written = 0
    while (written < n) written += fs.writeSync(dstFd, buf, written, n - written)
    pos += n
  }
}

function writeSeedWithSwitches(
  file: string,
  source: string,
  switches: readonly SingleEngineSwitchRecord[],
): InsertedSwitches {
  const srcFd = fs.openSync(source, 'r')
  try {
    const dstFd = fs.openSync(file, 'w', 0o600)
    try {
      const buf = Buffer.allocUnsafe(COPY_CHUNK)
      const baseEnd = wholeLinesEndOf(srcFd)
      let cursor = 0
      const inserted: { at: number; bytes: number }[] = []
      for (const sw of switches) {
        const cut = Math.max(cursor, Math.min(sw.afterByte, baseEnd))
        if (cut > cursor) copyRange(srcFd, dstFd, cursor, cut, buf)
        const line = Buffer.from(`${JSON.stringify(sw.entry)}\n`, 'utf8')
        let written = 0
        while (written < line.length) written += fs.writeSync(dstFd, line, written, line.length - written)
        inserted.push({ at: cut, bytes: line.length })
        cursor = cut
      }
      if (cursor < baseEnd) copyRange(srcFd, dstFd, cursor, baseEnd, buf)
      fs.chmodSync(file, 0o600)
      return inserted
    } finally {
      fs.closeSync(dstFd)
    }
  } finally {
    fs.closeSync(srcFd)
  }
}

/** First segment of a conversation that becomes multi-engine: the log starts
 *  as a byte copy of the chat's transcript so far (plus any single-engine
 *  switch markers recorded in its sidecar). Returns what was inserted where:
 *  every position kept in the transcript goes through positionInLog. */
export function seedUnifiedLog(file: string, source: string, switchesSource: string = source): InsertedSwitches {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const switches = switchesIn(source, switchesSource)
  // Built aside and renamed: a failed copy leaves no log behind, and only a
  // transcript that does not exist means an empty chat. Any other failure
  // (unreadable source, full disk) refuses the switch.
  const staged = `${file}.${process.pid}.seed`
  try {
    if (switches.length > 0 && fs.existsSync(source)) {
      const inserted = writeSeedWithSwitches(staged, source, switches)
      fs.renameSync(staged, file)
      return inserted
    }
    try {
      // A bounded file copy (its CLI may still write it), not a read into memory: hundreds of MB.
      copyBoundedSync(source, staged)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || fs.existsSync(source)) throw error
      /* an empty chat has no transcript yet */
      fs.writeFileSync(staged, '', { mode: 0o600 })
    }
    // A torn last line (process killed mid-write) is dropped, not copied.
    const fd = fs.openSync(staged, 'r+')
    try {
      const keep = wholeLinesEndOf(fd)
      if (keep < fs.fstatSync(fd).size) fs.ftruncateSync(fd, keep)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(staged, file)
  } catch (error) {
    fs.rmSync(staged, { force: true })
    throw error
  }
  return []
}
