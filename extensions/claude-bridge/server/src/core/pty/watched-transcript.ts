import type { HistoryRequest } from '../types/history'
import { debugLog } from '../logging'
import type { HistoryEnd, ShownRecord } from './transcript-touch'

/** One read of the transcript from its start. */
export interface TranscriptRead {
  /** False once the file was switched, replayed again or let go. */
  live: () => boolean
  signal: AbortSignal
  /** Its reads are over: a later cancel has nothing to abort. */
  done: () => void
}

/** The transcript a session's watcher follows, and how far its client has it.
 *  The parts of the watcher share this one object: a part that awaited
 *  something asks `current()` whether the file is still the one it began with. */
export class WatchedTranscript {
  filePath: string | null = null
  started = false
  stopped = false
  /** A search for the file ended with none: the chat has no history yet. */
  searched = false
  /** Where the delivered part of the file ends. */
  lastOffset = 0
  /** dev:ino of the file that `lastOffset` belongs to. */
  fileIdentity: string | null = null
  fileStamp: { size: number; mtime: number } | null = null
  /** The next page replaces what the client shows: another file, or this one rewritten. */
  replaceOnPage = false
  lastShown: ShownRecord | undefined
  pagedEnd: { head: string; pos: number } | null = null
  /** Start of the latest tail pass that found nothing past the delivered end. */
  readThrough = 0
  // Invalidation token for in-flight reads: a switch, a stop or a new replay
  // bumps it, or an old file's replay would go on and overwrite the new file's offset.
  private replays = 0
  private abort: AbortController | null = null
  private openedAt = 0

  constructor(
    /** The slug directory where this session's JSONL files live; null: not known, any of them. */
    public slugDir: string | null,
    public history?: HistoryRequest & { continued?: true },
  ) {}

  get paged(): boolean {
    return this.history?.mode === 'paged'
  }

  get generation(): number {
    return this.replays
  }

  /** Aborts the reads of the running replay. */
  get signal(): AbortSignal | undefined {
    return this.abort?.signal
  }

  /** Whether the file is still the one followed now, asked after an await. */
  current(): () => boolean {
    const { filePath, replays } = this
    return () => !this.stopped && this.filePath === filePath && this.replays === replays
  }

  /** Starts a read from the beginning; the one before it is over. */
  beginRead(): TranscriptRead {
    this.cancelRead()
    const abort = new AbortController()
    this.abort = abort
    const done = () => {
      if (this.abort === abort) this.abort = null
    }
    return { live: this.current(), signal: abort.signal, done }
  }

  /** Invalidate any running replay and abort its I/O. */
  cancelRead(): void {
    this.replays++
    this.abort?.abort()
    this.abort = null
  }

  readTo(startedAt: number): void {
    this.readThrough = Math.max(this.readThrough, startedAt)
  }

  /** Where the delivered paged history ends, the tail included: a later watcher of the same
   *  file continues from here (history preview, a wake). Null before the first page is done. */
  historyEnd(): HistoryEnd | null {
    return this.pagedEnd && { ...this.lastShown, ...this.pagedEnd, pos: Math.max(this.pagedEnd.pos, this.lastOffset) }
  }

  start(): void {
    this.started = true
    this.openedAt = Date.now()
    this.timing('watcher.start')
  }

  /** Milestones of the open path, stamped from `start()`.
   *
   *  Which step owns a slow chat open cannot be reasoned out from the code:
   *  three separate guesses were wrong before these numbers existed (the CLI
   *  writing the file, the mtime gate, the 512KB read). Cheap enough to leave
   *  on: a handful of lines per session open. */
  timing(step: string, extra = ''): void {
    const ms = this.openedAt ? Date.now() - this.openedAt : 0
    debugLog(`[jsonl-timing] +${String(ms)}ms ${step}${extra ? ' ' + extra : ''}`)
  }
}
