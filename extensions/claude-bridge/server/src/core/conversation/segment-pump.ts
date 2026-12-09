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
  private readonly reported = new Set<string>()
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
      this.flush()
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

  /** Copy everything complete that the native transcript holds now. Throws
   *  when reading or appending fails; the position stays at the last batch. */
  flush(): void {
    if (this.copying) return
    this.copying = true
    try {
      // Once the directory is due for a listing, this flush follows every
      // successor it finds, one file after another.
      let listing = false
      const mayList = () => listing || (listing = this.directoryChanged())
      for (let guard = 0; guard < 64; guard++) {
        if (!this.position.file) {
          if (!mayList()) return
          const first = nextTranscript(this.options.dir, this.options.since, null)
          if (!first) return
          this.adopt(first)
        }
        const file = this.position.file!
        this.copyTail()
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

  private copyTail(): void {
    const file = this.position.file!
    let fd: number
    try {
      fd = fs.openSync(file, 'r')
    } catch (error) {
      // Gone: its successor is looked for on the next listing.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    try {
      const size = fs.fstatSync(fd).size
      if (size === this.seenSize) return
      // The copied part was rewritten (a resume-time repair): find the copied
      // line again before reading on, or records after it are lost.
      const pos = this.position.pos
      if (pos > size || !anchorHolds(fd, pos, this.position.tail, fs.readSync)) this.reanchor(fd, file, size)
      if (size <= this.position.pos) {
        this.seenSize = size
        return
      }
      const end = this.lastNewline(fd, Math.max(this.scanned, this.position.pos), size)
      if (end < 0) {
        this.scanned = size
        this.seenSize = size
        return
      }
      this.copyLines(fd, file, this.position.pos, end + 1)
      // The bytes after the last newline were scanned too: they hold none.
      this.scanned = size
      // Only now: after a failed copy the next tick must read again.
      this.seenSize = size
    } finally {
      fs.closeSync(fd)
    }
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
    const buf = Buffer.allocUnsafe(Math.min(READ_CHUNK, to - from))
    let carry: Buffer[] = []
    let carryStart = from
    let entries: JsonlEntry[] = []
    let batchBytes = 0
    // Start of the last complete line read: the anchor of the next position.
    let lastLineStart = from
    const commit = (upTo: number) => {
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
        ...(upTo > lastLineStart ? { tail: this.anchorAt(fd, lastLineStart, upTo) } : {}),
      }
      this.options.onProgress?.(this.at)
    }
    const take = (bytes: Buffer, start: number, end: number) => {
      const text = bytes.toString('utf8')
      batchBytes += end - start
      if (!text.trim()) return
      try {
        entries.push(JSON.parse(text) as JsonlEntry)
      } catch {
        this.corrupt({ file, from: start, to: end })
      }
    }
    for (let pos = from; pos < to;) {
      const n = readFully(fd, buf, pos, Math.min(buf.length, to - pos))
      let lineStart = 0
      for (let i = buf.indexOf(NEWLINE, 0); i >= 0 && i < n; i = buf.indexOf(NEWLINE, i + 1)) {
        const piece = buf.subarray(lineStart, i)
        const bytes = carry.length ? Buffer.concat([...carry, piece]) : piece
        take(bytes, carryStart, pos + i + 1)
        lastLineStart = carryStart
        carry = []
        lineStart = i + 1
        carryStart = pos + i + 1
        if (batchBytes >= BATCH_BYTES) commit(carryStart)
      }
      if (lineStart < n) carry.push(Buffer.from(buf.subarray(lineStart, n)))
      pos += n
    }
    commit(carryStart)
  }

  private corrupt(line: CorruptLine): void {
    const key = `${line.file}:${line.from}`
    if (this.reported.has(key)) return
    this.reported.add(key)
    warnLog('Conversation copy skipped an unreadable transcript line', { ...line })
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
