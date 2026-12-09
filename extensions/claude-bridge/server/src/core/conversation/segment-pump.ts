// Copies a segment's native transcript into the conversation's unified log
// (unified-log.ts) as the engine writes it.
//
// The native transcript lives in the segment's own slug directory: the Claude
// CLI's JSONL, or the normalized transcript Bridge writes for a codex thread.
// The copy position (file + byte offset) is reported after every copied batch
// and kept in the manifest, so a restarted server continues where it stopped
// instead of duplicating or skipping entries. A Claude compaction continues
// the session in a NEW file of the same directory: once the current file is
// copied to its end, the pump moves on to the next newer file from its start,
// one file at a time, so no rotated file in between is skipped.
//
// Cost when nothing changes: one fstat of the current file and one stat of the
// directory per tick. The directory is listed only when its entries changed
// (its mtime) or on a periodic reconciliation. A line still being written is
// scanned once; later ticks read only the bytes appended since.
//
// A failing copy (EIO, a log write error) stays inside this pump: it is
// reported once, retried with growing delay, and reported again on recovery.
//
// A timer pass copies at most `passBytes` of source, so one session far
// behind cannot hold the shared event loop; stop() still drains everything.
// A single line may exceed the pass, up to `maxLineBytes`; a longer line is
// skipped without being buffered. A skipped line (unparseable or too long) is
// kept with its range and reason next to the unified log BEFORE the copy
// position moves past it: if it cannot be kept, the position stays.

import fs from 'node:fs'
import path from 'node:path'
import type { JsonlEntry } from '../../shared/jsonl-types'
import type { UnifiedLog } from './unified-log'
import { infoLog, warnLog } from '../logging'
import { anchorHolds, anchorOf, relocate, type LineAnchor } from './pump-anchor'

const POLL_MS = 250
/** A directory listing at least this often, whatever its mtime says. */
const RESCAN_MS = 5_000
const READ_CHUNK = 64 * 1024
/** Entries appended to the log per batch (source bytes). */
const BATCH_BYTES = 4 * 1024 * 1024
const RETRY_MIN_MS = 1_000
const RETRY_MAX_MS = 30_000
const NEWLINE = 0x0a
/** Source bytes one timer pass may copy. */
const PASS_BYTES = 16 * 1024 * 1024
/** A longer line is skipped instead of buffered. */
const MAX_LINE_BYTES = 64 * 1024 * 1024
/** Bytes of a skipped line kept for analysis. */
const KEEP_RAW_BYTES = 64 * 1024

/** Where skipped native lines of a unified log are kept (not a `.jsonl`: the
 *  log's directory is an engine slug directory). */
export function skippedLinesPath(logFile: string): string {
  return `${logFile}.skipped`
}

export interface PumpPosition {
  file: string | null
  pos: number
  /** The last copied line: proves pos still ends it (pump-anchor.ts). */
  tail?: LineAnchor
}

export interface CorruptLine {
  file: string
  from: number
  to: number
  reason: string
}

interface SkippedLine extends CorruptLine {
  /** The line's bytes (only the head of a line past the line limit). */
  raw: Buffer
}

export interface SegmentPumpOptions {
  /** Slug directory holding the segment's native transcript(s). */
  dir: string
  log: UnifiedLog
  from: PumpPosition
  /** Native files modified before this are not the segment's (ms). */
  since: number
  onProgress?: (position: PumpPosition) => void
  onCopiedRange?: (range: { from: number; to: number }) => void
  /** Native session id, from the transcript file name. */
  onNativeId?: (id: string) => void
  /** After the final copy of stop(). */
  onStop?: (position: PumpPosition) => void
  /** A complete line that is not JSON: skipped, with its byte range. */
  onCorruptLine?: (line: CorruptLine) => void
  pollMs?: number
  now?: () => number
  /** Source bytes per timer pass (PASS_BYTES). */
  passBytes?: number
  /** Longest line that is parsed (MAX_LINE_BYTES). */
  maxLineBytes?: number
}

interface Candidate {
  file: string
  mtime: number
}

/** (mtime, name) order: the transcript that continues `after`. */
const later = (a: Candidate, b: Candidate) => a.mtime > b.mtime || (a.mtime === b.mtime && a.file > b.file)

/** The oldest transcript of `dir` written after `after` (or the oldest one of
 *  the segment when there is no current file). */
function nextTranscript(dir: string, since: number, after: Candidate | null): string | null {
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  } catch {
    return null
  }
  let best: Candidate | null = null
  for (const name of names) {
    if (!name.endsWith('.jsonl')) continue
    const file = path.join(dir, name)
    let st: fs.Stats
    try {
      st = fs.statSync(file)
    } catch {
      continue
    }
    if (!st.isFile() || st.mtimeMs < since) continue
    const candidate = { file, mtime: st.mtimeMs }
    if (after && (file === after.file || !later(candidate, after))) continue
    if (!best || later(best, candidate)) best = candidate
  }
  return best?.file ?? null
}

export class SegmentPump {
  private position: PumpPosition
  private timer: ReturnType<typeof setInterval> | null = null
  private copying = false
  /** Bytes of the current file after `position.pos` known to hold no newline. */
  private scanned = 0
  private seenSize = -1
  private dirMtime: number | null = null
  private scannedAt = -Infinity
  private fault: { since: number; delay: number; nextAt: number } | null = null
  /** Source bytes the running flush may still copy. */
  private budget = Infinity
  /** A directory listing was due when the last pass ran out of budget. */
  private listingOwed = false
  private readonly reported = new Set<string>()
  /** Skipped lines already kept next to the log (file:from). */
  private readonly kept = new Set<string>()
  private readonly now: () => number

  constructor(private readonly options: SegmentPumpOptions) {
    this.position = { ...options.from }
    this.scanned = this.position.pos
    this.now = options.now ?? Date.now
  }

  get at(): PumpPosition {
    return { ...this.position }
  }

  /** True while copies fail and are being retried. */
  get faulted(): boolean {
    return this.fault !== null
  }

  start(): void {
    if (this.timer) return
    this.tick()
    this.timer = setInterval(() => this.tick(), this.options.pollMs ?? POLL_MS)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    try {
      this.flush()
    } catch (error) {
      warnLog('Conversation copy failed at stop; the stored position is kept', {
        dir: this.options.dir,
        file: this.position.file,
        pos: this.position.pos,
        error: String(error),
      })
    }
    this.options.onStop?.(this.at)
  }

  /** The timer's copy: a failure is this pump's, never the process's. */
  private tick(): void {
    const now = this.now()
    if (this.fault && now < this.fault.nextAt) return
    try {
      this.flush(this.options.passBytes ?? PASS_BYTES)
      if (this.fault) {
        infoLog('Conversation copy recovered', {
          dir: this.options.dir,
          file: this.position.file,
          failedForMs: now - this.fault.since,
        })
        this.fault = null
      }
    } catch (error) {
      if (!this.fault) {
        warnLog('Conversation copy failed; retrying', {
          dir: this.options.dir,
          file: this.position.file,
          pos: this.position.pos,
          error: String(error),
        })
        this.fault = { since: now, delay: RETRY_MIN_MS, nextAt: 0 }
      } else this.fault.delay = Math.min(this.fault.delay * 2, RETRY_MAX_MS)
      this.fault.nextAt = now + this.fault.delay
    }
  }

  /** Copy what is complete in the native transcript now, at most `budget`
   *  source bytes (plus one line up to the line limit). Throws when reading,
   *  keeping a skipped line or appending fails; the position stays at the
   *  last batch. */
  flush(budget = Infinity): void {
    if (this.copying) return
    this.copying = true
    this.budget = budget
    try {
      // Once the directory is due for a listing, this flush follows every
      // successor it finds, one file after another; a pass that runs out of
      // budget hands that listing on to the next pass.
      let listing = this.listingOwed
      this.listingOwed = false
      const mayList = () => listing || (listing = this.directoryChanged())
      for (let guard = 0; guard < 64; guard++) {
        if (!this.position.file) {
          if (!mayList()) return
          const first = nextTranscript(this.options.dir, this.options.since, null)
          if (!first) return
          this.adopt(first)
        }
        const file = this.position.file!
        // Out of budget: the rest of this file, and its successors, next pass.
        if (!this.copyTail()) {
          this.listingOwed = listing
          return
        }
        // Compaction: a newer file continues the session.
        if (!mayList()) return
        let mtime = -Infinity
        try {
          mtime = fs.statSync(file).mtimeMs
        } catch {
          /* gone: look for its successor */
        }
        const next = nextTranscript(this.options.dir, this.options.since, { file, mtime })
        if (!next) return
        this.adopt(next)
      }
    } finally {
      this.copying = false
    }
  }

  /** Whether the directory may hold a new transcript: its entries changed, or
   *  the periodic reconciliation is due. Records the listing it allows. */
  private directoryChanged(): boolean {
    let mtime: number
    try {
      mtime = fs.statSync(this.options.dir).mtimeMs
    } catch {
      return false
    }
    const now = this.now()
    if (mtime === this.dirMtime && now - this.scannedAt < RESCAN_MS) return false
    this.dirMtime = mtime
    this.scannedAt = now
    return true
  }

  private adopt(file: string): void {
    this.position = { file, pos: 0 }
    this.scanned = 0
    this.seenSize = -1
    this.options.onNativeId?.(path.basename(file, '.jsonl'))
    this.options.onProgress?.(this.at)
  }

  /** Copy the complete lines of the current file within the budget. False:
   *  the budget ran out before the file's end. */
  private copyTail(): boolean {
    const file = this.position.file!
    let fd: number
    try {
      fd = fs.openSync(file, 'r')
    } catch (error) {
      // Gone: its successor is looked for on the next listing.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true
      throw error
    }
    try {
      const size = fs.fstatSync(fd).size
      if (size === this.seenSize) return true
      // The copied part was rewritten (a resume-time repair): find the copied
      // line again before reading on, or records after it are lost.
      const pos = this.position.pos
      if (pos > size || !anchorHolds(fd, pos, this.position.tail, fs.readSync)) this.reanchor(fd, file, size)
      const from = this.position.pos
      if (size <= from) {
        this.seenSize = size
        return true
      }
      const window = Math.min(size, from + Math.max(0, this.budget))
      if (window <= from) return false
      const end = this.lastNewline(fd, Math.max(this.scanned, from), window)
      if (end >= 0) {
        this.copyLines(fd, file, from, end + 1)
        this.budget -= end + 1 - from
        // The bytes after the last newline were scanned too: they hold none.
        this.scanned = window
        if (window < size) return false
        // Only now: after a failed copy the next tick must read again.
        this.seenSize = size
        return true
      }
      if (window < size) {
        // One line longer than the pass: it is copied (or skipped, past the
        // line limit) on its own once its end is written.
        const lineEnd = this.firstNewline(fd, Math.max(this.scanned, window), size)
        if (lineEnd >= 0) {
          this.copyLines(fd, file, from, lineEnd + 1)
          this.budget -= lineEnd + 1 - from
          this.scanned = lineEnd + 1
          return false
        }
      }
      this.scanned = size
      this.seenSize = size
      return true
    } finally {
      fs.closeSync(fd)
    }
  }

  /** Offset of the first newline in [from, to), read forwards; -1 if none. */
  private firstNewline(fd: number, from: number, to: number): number {
    const buf = Buffer.allocUnsafe(Math.min(READ_CHUNK, Math.max(1, to - from)))
    for (let lo = from; lo < to;) {
      const n = readFully(fd, buf, lo, Math.min(buf.length, to - lo))
      const nl = buf.subarray(0, n).indexOf(NEWLINE)
      if (nl >= 0) return lo + nl
      lo += n
    }
    return -1
  }

  private anchorAt(fd: number, from: number, to: number): LineAnchor {
    const line = Buffer.allocUnsafe(to - from)
    readFully(fd, line, from, line.length)
    return anchorOf(line)
  }

  /** Move to the end of the copied line in the rewritten file (pump-anchor.ts). */
  private reanchor(fd: number, file: string, size: number): void {
    const from = this.position.pos
    const pos = relocate(fd, size, from, this.position.tail, (uuid) => this.options.log.has(uuid), fs.readSync)
    warnLog('Conversation copy re-anchored: the native transcript was rewritten before the copied position', {
      dir: this.options.dir,
      file,
      from,
      to: pos,
      anchored: this.position.tail !== undefined,
    })
    this.position = { file, pos }
    this.scanned = pos
    this.options.onProgress?.(this.at)
  }

  /** Offset of the last newline in [from, to), read backwards; -1 if none. */
  private lastNewline(fd: number, from: number, to: number): number {
    if (from >= to) return -1
    const buf = Buffer.allocUnsafe(Math.min(READ_CHUNK, to - from))
    for (let hi = to; hi > from;) {
      const lo = Math.max(from, hi - buf.length)
      const n = readFully(fd, buf, lo, hi - lo)
      const nl = buf.subarray(0, n).lastIndexOf(NEWLINE)
      if (nl >= 0) return lo + nl
      hi = lo
    }
    return -1
  }

  /** Parse the complete lines of [from, to) and append them in batches; the
   *  position follows each appended batch. */
  private copyLines(fd: number, file: string, from: number, to: number): void {
    const maxLine = this.options.maxLineBytes ?? MAX_LINE_BYTES
    const buf = Buffer.allocUnsafe(Math.min(READ_CHUNK, to - from))
    let carry: Buffer[] = []
    let carryBytes = 0
    // The line being read passed the line limit: only its head is held.
    let oversized: Buffer | null = null
    let carryStart = from
    let entries: JsonlEntry[] = []
    let skipped: SkippedLine[] = []
    let batchBytes = 0
    // Start of the last complete line read: the anchor of the next position.
    let lastLineStart = from
    let lastLineAnchored = true
    const commit = (upTo: number) => {
      // The skipped lines are kept before the position moves past them.
      this.keep(skipped)
      skipped = []
      if (entries.length > 0) {
        const before = this.options.log.size()
        this.options.log.append(entries)
        const after = this.options.log.size()
        if (after > before) this.options.onCopiedRange?.({ from: before, to: after })
      }
      entries = []
      batchBytes = 0
      this.position = {
        file,
        pos: upTo,
        ...(upTo > lastLineStart && lastLineAnchored ? { tail: this.anchorAt(fd, lastLineStart, upTo) } : {}),
      }
      this.options.onProgress?.(this.at)
    }
    const skip = (raw: Buffer, start: number, end: number, reason: string) =>
      skipped.push({ file, from: start, to: end, reason, raw })
    const take = (bytes: Buffer, start: number, end: number) => {
      batchBytes += end - start
      lastLineAnchored = true
      if (oversized) {
        skip(oversized, start, end, `line exceeds ${maxLine} bytes`)
        lastLineAnchored = false
        return
      }
      const text = bytes.toString('utf8')
      if (!text.trim()) return
      try {
        entries.push(JSON.parse(text) as JsonlEntry)
      } catch (error) {
        skip(bytes, start, end, error instanceof Error ? error.message : String(error))
      }
    }
    const hold = (piece: Buffer) => {
      if (oversized) return
      if (carryBytes + piece.length > maxLine) {
        oversized = Buffer.concat([...carry, piece]).subarray(0, KEEP_RAW_BYTES)
        carry = []
        carryBytes = 0
        return
      }
      carry.push(Buffer.from(piece))
      carryBytes += piece.length
    }
    for (let pos = from; pos < to;) {
      const n = readFully(fd, buf, pos, Math.min(buf.length, to - pos))
      let lineStart = 0
      for (let i = buf.indexOf(NEWLINE, 0); i >= 0 && i < n; i = buf.indexOf(NEWLINE, i + 1)) {
        const piece = buf.subarray(lineStart, i)
        if (!oversized && carryBytes + piece.length > maxLine) hold(piece)
        const bytes = oversized ?? (carry.length ? Buffer.concat([...carry, piece]) : piece)
        take(bytes, carryStart, pos + i + 1)
        lastLineStart = carryStart
        carry = []
        carryBytes = 0
        oversized = null
        lineStart = i + 1
        carryStart = pos + i + 1
        if (batchBytes >= BATCH_BYTES) commit(carryStart)
      }
      if (lineStart < n) hold(buf.subarray(lineStart, n))
      pos += n
    }
    commit(carryStart)
  }

  /** Keep skipped lines next to the unified log, then report them. Throws
   *  when they cannot be kept: the caller's position must not move. */
  private keep(lines: SkippedLine[]): void {
    const fresh = lines.filter((line) => !this.kept.has(`${line.file}:${line.from}`))
    if (fresh.length > 0) {
      const records = fresh.map(({ file, from, to, reason, raw }) => {
        const truncated = raw.length > KEEP_RAW_BYTES || raw.length < to - from - 1
        return (
          JSON.stringify({
            file,
            from,
            to,
            reason,
            raw: raw.subarray(0, KEEP_RAW_BYTES).toString('utf8'),
            ...(truncated ? { truncated: true } : {}),
          }) + '\n'
        )
      })
      fs.mkdirSync(path.dirname(this.options.log.file), { recursive: true })
      fs.appendFileSync(skippedLinesPath(this.options.log.file), records.join(''))
      for (const line of fresh) this.kept.add(`${line.file}:${line.from}`)
    }
    for (const { file, from, to, reason } of lines) this.corrupt({ file, from, to, reason })
  }

  private corrupt(line: CorruptLine): void {
    const key = `${line.file}:${line.from}`
    if (this.reported.has(key)) return
    this.reported.add(key)
    warnLog('Conversation copy skipped an unreadable transcript line', {
      ...line,
      keptIn: skippedLinesPath(this.options.log.file),
    })
    this.options.onCorruptLine?.(line)
  }
}

function readFully(fd: number, buf: Buffer, position: number, length: number): number {
  let read = 0
  while (read < length) {
    const n = fs.readSync(fd, buf, read, length - read, position + read)
    if (n === 0) throw new Error('Native transcript shrank while it was copied')
    read += n
  }
  return read
}
