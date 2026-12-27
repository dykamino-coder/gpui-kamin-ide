// The conversation log of a chat that changed its model before it changed its
// engine. Claude's transcript is its own file, so Bridge keeps those switches
// beside it with the byte they follow (switch-record.ts). The first engine
// switch writes them into the log, which moves every row behind them.

import { present } from '../utils/file-state'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { copyBoundedSync } from '../utils/bounded-copy'
import { readSingleEngineSwitches, type SingleEngineSwitchRecord } from './switch-record'
import { allRows } from './log-rows'
import { activeRows } from './active-history'
import { wholeLinesEnd, wholeLinesEndOf, type LogItem } from './log-read'

const COPY_CHUNK = 64 * 1024
const STAGE_CHUNK = 1024 * 1024

/** The switches recorded beside `switchesSource`, each at a line start of `file`.
 *  A repair before a resume rewrites the transcript's tail, and what it removes
 *  moves the later rows: a mark that then points into a row goes before it. */
function switchesIn(file: string, switchesSource: string): SingleEngineSwitchRecord[] {
  const switches = readSingleEngineSwitches(switchesSource)
  if (!switches.length || !present(file)) return switches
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

/** The rows of a transcript with any single-engine sidecar switches interleaved
 *  at their exact byte boundaries (offsets stay native-file offsets for cursor math). */
export async function* rowsWithSwitches(
  file: string,
  from = 0,
  to = Infinity,
  switchesSource: string = file,
): AsyncGenerator<LogItem> {
  const switches = switchesIn(file, switchesSource).filter((s) => s.afterByte >= from && s.afterByte <= to)
  const marker = ({ entry, afterByte }: SingleEngineSwitchRecord) => ({ entry, offset: afterByte, end: afterByte })
  for await (const row of activeRows(file, from, to)) {
    while (switches[0] && switches[0].afterByte <= row.offset) yield marker(switches.shift()!)
    yield row
  }
  yield* switches.map(marker)
}

export const readLogEntriesWithSwitches = (...range: Parameters<typeof rowsWithSwitches>): Promise<LogItem[]> =>
  allRows(rowsWithSwitches(...range))

const markerLine = (sw: SingleEngineSwitchRecord) => Buffer.from(`${JSON.stringify(sw.entry)}\n`, 'utf8')

/** The first part of a log, written while the leaving engine still works. */
export interface StagedLog {
  file: string
  /** Transcript bytes it holds, and the switches written between them. */
  end: number
  inserted: { at: number; bytes: number }[]
}

/** Copying hundreds of megabytes at the moment of the switch would hold every
 *  other chat: nearly all of the log is written before it, and seedUnifiedLog
 *  adds what the transcript has gained since. */
export async function stageUnifiedLog(file: string, source: string, switchesSource = source): Promise<StagedLog> {
  const end = wholeLinesEnd(source)
  const staged: StagedLog = { file: `${file}.${process.pid}.staged`, end, inserted: [] }
  await fsp.mkdir(path.dirname(file), { recursive: true })
  const from = await fsp.open(source, 'r')
  try {
    const to = await fsp.open(staged.file, 'w', 0o600)
    try {
      const buf = Buffer.allocUnsafe(Math.min(STAGE_CHUNK, Math.max(end, 1)))
      let cursor = 0
      const copyTo = async (until: number) => {
        while (cursor < until) {
          const { bytesRead } = await from.read(buf, 0, Math.min(buf.length, until - cursor), cursor)
          if (!bytesRead) throw new Error('Chat transcript shrank while it was copied')
          await to.writeFile(buf.subarray(0, bytesRead))
          cursor += bytesRead
        }
      }
      for (const sw of switchesIn(source, switchesSource)) {
        if (sw.afterByte >= end) break
        await copyTo(sw.afterByte)
        const line = markerLine(sw)
        await to.writeFile(line)
        staged.inserted.push({ at: cursor, bytes: line.length })
      }
      await copyTo(end)
    } finally {
      await to.close()
    }
  } catch (error) {
    dropStagedLog(staged)
    throw error
  } finally {
    await from.close()
  }
  return staged
}

export function dropStagedLog(staged: StagedLog | undefined): void {
  if (staged) fs.rmSync(staged.file, { force: true })
}

/** Whether `staged` is still how the log of this transcript begins. */
function begins({ file, end, inserted }: StagedLog, source: string, switches: readonly SingleEngineSwitchRecord[]) {
  const size = fs.statSync(file, { throwIfNoEntry: false })?.size
  const before = switches.filter((s) => s.afterByte < end)
  return (
    size === positionInLog(inserted, end) &&
    before.length === inserted.length &&
    before.every((s, i) => s.afterByte === inserted[i]!.at) &&
    lastBytes(file, size).equals(lastBytes(source, end))
  )
}

function lastBytes(file: string, end: number): Buffer {
  const bytes = Buffer.alloc(Math.min(4096, end))
  const fd = fs.openSync(file, 'r')
  try {
    return bytes.subarray(0, fs.readSync(fd, bytes, 0, bytes.length, end - bytes.length))
  } finally {
    fs.closeSync(fd)
  }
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

/** Write what `log` lacks of the seed: the transcript after byte `written.end`
 *  and the switches from there on. */
function writeSeedWithSwitches(
  file: string,
  source: string,
  switches: readonly SingleEngineSwitchRecord[],
  written: Pick<StagedLog, 'end' | 'inserted'> = { end: 0, inserted: [] },
): InsertedSwitches {
  const srcFd = fs.openSync(source, 'r')
  try {
    const dstFd = fs.openSync(file, written.end ? 'a' : 'w', 0o600)
    try {
      const buf = Buffer.allocUnsafe(COPY_CHUNK)
      const baseEnd = wholeLinesEndOf(srcFd)
      let cursor = written.end
      const inserted = [...written.inserted]
      for (const sw of switches.slice(inserted.length)) {
        const cut = Math.max(cursor, Math.min(sw.afterByte, baseEnd))
        if (cut > cursor) copyRange(srcFd, dstFd, cursor, cut, buf)
        const line = markerLine(sw)
        let done = 0
        while (done < line.length) done += fs.writeSync(dstFd, line, done, line.length - done)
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
export function seedUnifiedLog(
  file: string,
  source: string,
  switchesSource: string = source,
  begun?: StagedLog,
): InsertedSwitches {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const switches = switchesIn(source, switchesSource)
  if (begun && begins(begun, source, switches)) {
    const inserted = writeSeedWithSwitches(begun.file, source, switches, begun)
    fs.renameSync(begun.file, file)
    return inserted
  }
  // Built aside and renamed: a failed copy leaves no log behind, and only a
  // transcript that does not exist means an empty chat. Any other failure
  // (unreadable source, full disk) refuses the switch.
  const staged = `${file}.${process.pid}.seed`
  try {
    if (switches.length > 0 && present(source)) {
      const inserted = writeSeedWithSwitches(staged, source, switches)
      fs.renameSync(staged, file)
      return inserted
    }
    try {
      // A bounded file copy (its CLI may still write it), not a read into memory: hundreds of MB.
      copyBoundedSync(source, staged)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || present(source)) throw error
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
