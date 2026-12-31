import fsp from 'node:fs/promises'
import path from 'node:path'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { noteAppended } from '../engine/transcript-digest'
import { watchActivity, type ActivityWatch } from '../utils/file-activity'
import { registeredTimers } from '../utils/registered-timers'
import { fingerprintTranscript } from './jsonl-fingerprint'
import { TranscriptTail } from './jsonl-tail'
import type { LiveSegmentIndex } from './live-segment-index'
import type { TranscriptOutput } from './transcript-output'
import { unlessRewritten } from './transcript-touch'
import type { WatchedTranscript } from './watched-transcript'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.jsonl-live-tail')
// Complete records read per pass (a longer single record is read whole).
// Further growth is picked up by an immediate follow-up pass.
export const TAIL_BATCH_BYTES = 4 * 1024 * 1024

interface TailHost {
  /** A new user entry: input counting. */
  userEntry?: (entry: JsonlEntry) => void
  /** A pass is over. */
  read: () => void
  /** The file is not the one the offset belongs to any more: replay it. */
  rewritten: (filePath: string) => void
}

/** Follows the transcript as the CLI appends to it: a pass runs when the file
 *  changes and hands every new record to the client once, in file order. */
export class LiveTail {
  private timer: ActivityWatch | null = null
  private debounce: ReturnType<typeof setTimeout> | null = null
  private reading = false
  /** A change signal arrived during a tail read, whose range was already sized: it runs again. */
  private rescanRequested = false
  /** More records wait behind the last pass. */
  private behind = false
  /** Held descriptor of the tailed file (one read per pass, jsonl-tail.ts). */
  private tail: TranscriptTail | null = null

  constructor(
    private readonly at: WatchedTranscript,
    private readonly output: TranscriptOutput,
    private readonly index: LiveSegmentIndex,
    private readonly host: TailHost,
  ) {}

  /** Watches the file from `at.lastOffset` on. */
  start(): void {
    if (this.at.stopped) return
    this.unwatch()
    if (!this.at.filePath) return

    // Bound latency from the first event even during continuous writes.
    const schedule = () => {
      if (this.debounce) return
      this.debounce = setTimeout(() => {
        this.debounce = null
        if (!this.at.stopped) void this.check()
      }, 20)
    }
    this.timer = watchActivity(path.dirname(this.at.filePath), schedule, () => this.check())
  }

  /** A replay owns the reads now. An old tail continuation must not keep the
   *  next poller locked or clear its lock on eventual completion. */
  pause(): void {
    this.unwatch()
    this.reading = false
  }

  /** Another file is followed next, or none. */
  release(): void {
    this.pause()
    this.close()
  }

  /** Lets the file go; the next pass opens it again. */
  close(): void {
    this.tail?.close()
    this.tail = null
  }

  private unwatch(): void {
    if (this.debounce) clearTimeout(this.debounce)
    this.debounce = null
    this.timer?.clear()
    this.timer = null
  }

  /** The file has probably changed. */
  poke(): void {
    if (this.timer) void this.check()
  }

  /** Whether a pass begun at or after `since` read the file to its end;
   *  when not, one is requested. A receipt verdict waits for this evidence. */
  readSince(since: number): boolean {
    // Not tailing (no file yet, replaying, stopped): no pass can add evidence.
    if (this.at.stopped || !this.at.filePath || !this.timer || this.at.readThrough >= since) return true
    void this.check()
    return false
  }

  private async check(): Promise<void> {
    const { at } = this
    const { filePath } = at
    if (!filePath || at.stopped) return
    // Set BEFORE the first await — fs.watch debounce and the safety-net
    // interval both check this flag, and an async gap here let them race
    // into a double read of the same range.
    if (this.reading) {
      this.rescanRequested = true
      return
    }
    this.reading = true
    this.rescanRequested = false
    this.behind = false
    const live = at.current()

    try {
      await this.pass(filePath, live)
    } catch {
      // File might be temporarily unavailable: drop the descriptor, reopen next pass.
      this.tail?.close()
    } finally {
      if (live()) {
        this.reading = false
        this.host.read()
        if (this.behind || this.rescanRequested) {
          this.rescanRequested = false
          setImmediate(() => void this.check())
        }
      }
    }
  }

  private async pass(filePath: string, live: () => boolean): Promise<void> {
    const { at } = this
    const startedAt = Date.now()
    if (this.tail?.filePath !== filePath) {
      this.tail?.close()
      this.tail = new TranscriptTail(filePath, TAIL_BATCH_BYTES)
    }
    const { tail } = this
    // One positional read on the held descriptor (jsonl-tail.ts). Metadata
    // comes back only when there is nothing new at our offset.
    const passStart = at.lastOffset
    const pass = await tail.read(passStart)
    if (!live()) return
    const opened = tail.identity
    if (at.fileIdentity && opened && opened !== at.fileIdentity) {
      this.host.rewritten(filePath)
      return
    }
    if (pass.stat) {
      const retimed = at.fileStamp?.size === pass.stat.size && at.fileStamp.mtime !== pass.stat.mtimeMs
      const stat = retimed ? await unlessRewritten(filePath, pass.stat, at.historyEnd()) : pass.stat
      if (!stat || stat.size < at.lastOffset || (at.fileIdentity && stat.identity !== at.fileIdentity)) {
        if (live()) this.host.rewritten(filePath)
        return
      }
      if (!live()) return
      at.fileStamp = { size: stat.size, mtime: stat.mtimeMs }
      // Appended between our read and the stat: look again.
      this.behind = stat.size > at.lastOffset
      if (!this.behind) at.readTo(startedAt)
      return
    }
    const { entries, spans, endPos, truncated } = pass
    // The records came from the descriptor; the path may have been replaced
    // while they were read. One stat proves they still belong to it.
    const current = await fsp.stat(filePath)
    if (!live()) return
    if (current.size < endPos || (at.fileIdentity && `${current.dev}:${current.ino}` !== at.fileIdentity)) {
      this.host.rewritten(filePath)
      return
    }

    noteAppended(filePath)
    if (entries.length === 0) {
      // Only skipped/torn lines (no complete entries yet) — advance past the
      // clean prefix and wait for the rest.
      at.lastOffset = Math.max(at.lastOffset, endPos)
      this.behind = truncated
      return
    }

    // Paged counters follow the forward index, independently of delivery.
    // When the index has reached the tail, the records just parsed extend it
    // (one parse per record); only a lagging index re-reads the file.
    if (at.paged) await this.index.extend(entries, spans, passStart, endPos)
    if (!live()) return

    // A transcript opened empty had no page to fingerprint. Its first live
    // records must give the next watcher the same continuation as a page.
    const first = at.paged && !at.pagedEnd?.pos ? await fingerprintTranscript(filePath) : null
    if (!live()) return

    // Deliver BEFORE advancing the offset: if the socket cannot take the
    // frame, wait for it to drain (no re-read, no re-serialise); the offset
    // only moves past entries the client actually got, so a slow client can
    // never lose transcript lines.
    if (!(await this.output.deliver(entries, false, live))) return
    // Whole-file clients commit their index only after delivery.
    if (!at.paged) await this.index.extend(entries, spans, passStart, endPos)
    if (!live()) return
    at.lastOffset = Math.max(at.lastOffset, endPos)
    this.behind = truncated
    if (first) at.pagedEnd = { head: first.head, pos: at.lastOffset }
    let sawBoundary = false
    for (const parsed of entries) {
      if (parsed.type === 'user') this.host.userEntry?.(parsed)
      if (parsed.type === 'system' && (parsed as { subtype?: string }).subtype === 'compact_boundary')
        sawBoundary = true
    }
    // A live /compact appends a compact_boundary to the SAME file, so it rides
    // the tail — rebuild + resend the segment index now.
    if (sawBoundary) void this.index.rebuild()
  }
}
