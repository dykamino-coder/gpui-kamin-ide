// Copies a segment's native transcript into unified-log.ts as the engine writes it.
// The native transcript lives in the segment's own slug directory: the Claude
// CLI's JSONL, or the normalized transcript Bridge writes for a codex thread.
// The copy position (file + byte offset) is reported after every copied batch
// and kept in the manifest, so a restarted server continues where it stopped
// instead of duplicating or skipping entries. A Claude compaction continues
// the session in a NEW file of the same directory: once the current file is
// copied to its end, the pump moves on to the next newer file from its start,
// one file at a time, so no rotated file in between is skipped.
//
// A copy runs when the directory reports a change (pump-trigger.ts); nothing
// runs while nothing changes, apart from one slow asynchronous safety check.
// The directory is listed only when its mtime changed or on a reconciliation.
// A failing copy stays inside this pump and is retried with growing delay.
//
// A pass copies at most `passBytes` of source; stop() still drains everything.
// A line longer than `maxLineBytes` is skipped without being buffered. A skipped
// line is kept next to the unified log BEFORE the copy position moves past it.

import fs from 'node:fs'
import path from 'node:path'
import { infoLog, warnLog } from '../logging'
import { anchorHolds, relocate } from './pump-anchor'
import { anchorAt, firstNewline, lastNewline, lineBatches } from './pump-lines'
import { ListingClock, pendingWork, successors } from './pump-listing'
import type { PumpPosition, SegmentPumpOptions } from './pump-options'
import { CopyRetry } from './pump-retry'
import { PumpTrigger } from './pump-trigger'
import { SkippedLines } from './skipped-lines'

/** The next pass after one that did not finish: the loop serves others first. */
const CONTINUE_MS = 10
/** Source bytes one timer pass may copy. */
const PASS_BYTES = 16 * 1024 * 1024
/** A longer line is skipped instead of buffered. */
const MAX_LINE_BYTES = 64 * 1024 * 1024
export class SegmentPump {
  private position: PumpPosition
  private trigger: PumpTrigger | null = null
  private copying = false
  /** Bytes of the current file after `position.pos` known to hold no newline. */
  private scanned = 0
  private seenSize = -1
  private seenMtime = -Infinity
  private seenCtime = -1
  private readonly listing: ListingClock
  private readonly retry: CopyRetry
  /** Source bytes the running flush may still copy. */
  private budget = Infinity
  private listingOwed = false
  private readonly skipped: SkippedLines
  private accepts: SegmentPumpOptions['accepts']

  constructor(private readonly options: SegmentPumpOptions) {
    this.position = { ...options.from }
    this.scanned = this.position.pos
    const now = options.now ?? Date.now
    this.retry = new CopyRetry(now)
    this.listing = new ListingClock(options.dir, now)
    this.skipped = new SkippedLines(options.log.file, options.onCorruptLine)
    this.accepts = options.accepts
  }

  get at(): PumpPosition {
    return { ...this.position }
  }

  /** True while copies fail and are being retried. */
  get faulted(): boolean {
    return this.retry.active
  }

  start(): void {
    if (this.trigger) return
    const { dir, since } = this.options
    const copied = () => ({
      dir,
      since,
      accepts: this.accepts,
      file: this.position.file,
      size: this.seenSize,
      mtime: this.seenMtime,
      ctime: this.seenCtime,
    })
    this.trigger = new PumpTrigger(
      dir,
      () => this.tick(),
      () => pendingWork(copied()),
    )
    this.trigger.start()
  }

  /** `leaving`: no newer transcript is copied. */
  stop(leaving = false): void {
    if (leaving) this.accepts = () => false
    this.trigger?.stop()
    this.trigger = null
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

  /** The trigger's copy: a failure is this pump's, never the process's.
   * Returns when to copy again: a pass left work, or a failure's retry. */
  private tick(): number | undefined {
    const { wait } = this.retry
    if (wait > 0) return wait
    try {
      if (!this.options.log.ready) return CONTINUE_MS // the rows wait in the native transcript
      const drained = this.flush(this.options.passBytes ?? PASS_BYTES)
      const failedForMs = this.retry.recovered()
      if (failedForMs !== undefined)
        infoLog('Conversation copy recovered', { dir: this.options.dir, file: this.position.file, failedForMs })
      return drained ? undefined : CONTINUE_MS
    } catch (error) {
      if (!this.retry.active)
        warnLog('Conversation copy failed; retrying', {
          dir: this.options.dir,
          file: this.position.file,
          pos: this.position.pos,
          error: String(error),
        })
      return this.retry.failed()
    }
  }

  /** Copy what is complete in the native transcript now, at most `budget`
   *  source bytes (plus one line up to the line limit). Throws when reading,
   *  keeping a skipped line or appending fails; the position stays at the
   *  last batch. False: the budget ran out before everything was copied. */
  flush(budget = Infinity): boolean {
    if (this.copying) return true
    this.copying = true
    this.budget = budget
    try {
      // The directory and its first journal may have the same mtime.
      if (this.position.file && !this.copyTail()) return false
      if (budget !== Infinity && !this.listingOwed && !this.listing.due() && this.position.file) return true
      this.listingOwed = true
      const { dir, since } = this.options
      const files = successors(dir, since, this.position.file, this.seenMtime, this.accepts)
      let remaining = budget === Infinity ? Infinity : this.budget < budget ? 63 : 64
      for (const { file, time } of files) {
        if (remaining-- <= 0 || this.budget <= 0) return false
        this.seenMtime = time
        this.adopt(file)
        if (!this.copyTail()) return false
      }
      this.listingOwed = false
      return true
    } finally {
      this.copying = false
    }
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
      const { size, mtimeMs, ctimeMs } = fs.fstatSync(fd)
      if (size === this.seenSize && mtimeMs === this.seenMtime && ctimeMs === this.seenCtime) return true
      if (size <= this.seenSize) this.scanned = this.position.pos
      this.seenSize = -1
      this.seenMtime = mtimeMs
      this.seenCtime = ctimeMs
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
      const end = lastNewline(fd, Math.max(this.scanned, from), window)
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
        const lineEnd = firstNewline(fd, Math.max(this.scanned, window), size)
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

  /** Append the complete lines of [from, to); the position follows each batch. */
  private copyLines(fd: number, file: string, from: number, to: number): void {
    const { log, maxLineBytes = MAX_LINE_BYTES, onCopiedRange, onProgress } = this.options
    for (const { entries, skipped, end, last } of lineBatches(fd, file, from, to, maxLineBytes)) {
      // The skipped lines are kept before the position moves past them.
      this.skipped.keep(skipped)
      if (entries.length > 0) {
        const before = log.size()
        log.append(entries)
        const after = log.size()
        if (after > before) onCopiedRange?.({ from: before, to: after })
      }
      this.position = { file, pos: end, ...(last && { tail: anchorAt(fd, last) }) }
      this.skipped.committed()
      onProgress?.(this.at)
    }
  }
}
