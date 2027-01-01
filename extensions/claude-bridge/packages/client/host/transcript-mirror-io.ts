// A local copy of a session's transcript, so restarting the IDE doesn't mean
// pulling the whole thing over the network again.
//
// Measured on a real session: 85MB / 30 971 records took 15–20s from the server,
// against 286ms to read the same bytes from disk and 509ms to parse ALL of them
// (far less for the tail, which is all the chat needs to paint). The mirror
// turns "download everything, every launch" into "read locally, ask only for
// what arrived since".
//
// Correctness rests on the cursor being meaningful. Records carry `_pos` — their
// byte offset in the server's file — which is stable across replays, unlike
// `_ord`, a per-process counter the server re-tags on every read. Alongside the
// records we store the file's fingerprint; if the server reports a different
// one, the transcript was rewritten (the CLI compacts by rewriting) and the
// mirror is NOT a prefix of it. Extending it then would splice new records onto
// stale ones and fabricate a conversation that never happened, so that case
// throws the mirror away instead.
import { transcriptStorage, type FileSink } from './transcript-storage.js'
import { invalidateTail, readMirrorSince, readMirrorTail } from './mirror-tail.js'

import { MAX_PENDING_BYTES, type MirrorCursor, type MirrorState, type Sidecar } from './mirror-records.js'
import { MirrorRange } from './mirror-range.js'
import { errorText } from '@kamin/bridge-contracts/error-text'

/** Every writer of one mirror file, across the instances a session creates
 *  over reconnects, writes in one order: a new instance waits for the old one. */
const fileQueues = new Map<string, Promise<void>>()

export class TranscriptMirrorIO {
  protected readonly file: string
  protected readonly sidecar: string
  protected stream: FileSink | null = null
  protected cursor: MirrorCursor | null = null
  /** Writes are chained so a burst of arriving batches cannot interleave. */
  protected queue: Promise<void> = Promise.resolve()
  protected readonly maxPendingBytes: number
  protected pendingBytes = 0
  /** After close nothing is written by this instance again. */
  protected closed = false
  protected state: MirrorState = 'ok'
  protected error: string | undefined

  constructor(dir: string, conversationId: string, options: { maxPendingBytes?: number } = {}) {
    this.file = transcriptStorage().join(dir, `${conversationId}.jsonl`)
    this.sidecar = transcriptStorage().join(dir, `${conversationId}.cursor.json`)
    this.maxPendingBytes = options.maxPendingBytes ?? MAX_PENDING_BYTES
  }

  /** `behind`: writes stopped at the cursor because the disk fell behind;
   *  `failed`: a write failed. Either way the cursor names only what is on
   *  disk, so the next resume asks the server for the rest. */
  status(): { state: MirrorState; error?: string } {
    return this.error === undefined ? { state: this.state } : { state: this.state, error: this.error }
  }

  protected stop(state: Exclude<MirrorState, 'ok'>, error: unknown): void {
    if (this.state === 'failed') return
    this.state = state
    this.error = errorText(error)
    console.warn(`[transcript-mirror] ${transcriptStorage().basename(this.file)} ${state}: ${this.error}`)
    if (state === 'failed') {
      this.stream?.destroy()
      this.stream = null
    }
  }

  protected enqueue(task: () => Promise<void>): Promise<void> {
    invalidateTail(this.file)
    this.readingCursor = undefined
    const previous = fileQueues.get(this.file) ?? Promise.resolve()
    const next = previous.then(task).catch((error: unknown) => this.stop('failed', error))
    fileQueues.set(this.file, next)
    void next.then(() => { if (fileQueues.get(this.file) === next) fileQueues.delete(this.file) })
    this.queue = next
    return next
  }

  protected openStream(): FileSink {
    const stream = transcriptStorage().appendSink(this.file)
    // A stream error (disk full, file replaced by a directory) ends this run's
    // mirroring; without a listener it would escape to the process.
    stream.on('error', (error) => { if (this.stream === stream) this.stop('failed', error) })
    return stream
  }

  /** Where the copy ended before the rows that memory holds were added to it.
   *  Undefined: every row of it came from memory, or it has not been read. */
  kept: number | undefined

  /** Counts the memories the rows come from: a write can outlive the one it is of. */
  protected memory = 0

  /** Memory was emptied: what the copy has, it alone has. */
  keepAll(): void {
    this.memory++
    this.kept = this.cursor?.pos
  }

  /** What we can prove we already hold. `null` = nothing usable. */
  readCursor(): Promise<MirrorCursor | null> {
    if (this.resetting) return Promise.resolve(null)
    if (this.cursor) return Promise.resolve(this.cursor)
    if (this.readingCursor) return this.readingCursor
    const read = this.loadCursor(this.resetEpoch).finally(() => {
      if (this.readingCursor === read) this.readingCursor = undefined
    })
    this.readingCursor = read
    return read
  }

  protected readingCursor?: Promise<MirrorCursor | null> | undefined

  protected resetEpoch = 0
  protected resetting = false

  protected async loadCursor(epoch: number): Promise<MirrorCursor | null> {
    try {
      const raw = await transcriptStorage().readText(this.sidecar)
      const parsed = JSON.parse(raw) as Sidecar
      if (parsed.v !== 3 || typeof parsed.pos !== 'number' || !parsed.head) return null
      // A sidecar claiming more than the file holds means we died mid-write;
      // trusting it would ask the server to resume past records we never stored.
      const size = await transcriptStorage().size(this.file)
      if (size === 0) return null
      // Local-size check (C9): mirror shorter than at sidecar write = torn
      // tail → the cursor lies about what we hold; full pull instead of a
      // permanent history hole. `>=` is fine — appends after the debounced
      // sidecar write only make the file longer.
      if (typeof parsed.size === 'number' && size < parsed.size) return null
      if (epoch !== this.resetEpoch || this.cursor) return this.cursor
      this.cursor = { head: parsed.head, pos: parsed.pos, lastUuid: parsed.lastUuid, lastPos: parsed.lastPos }
      this.kept ??= parsed.pos
      return this.cursor
    } catch {
      return null // no mirror yet, or unreadable — caller falls back to a full pull
    }
  }

  /** Read up to `count` records whose byte offset (`_pos`) is BEFORE `beforePos`,
   *  returned oldest→newest (ready to prepend above the current window). The
   *  foundation for scroll-up: the chat holds only a recent window in the webview
   *  heap, and pulls the preceding page from this disk copy on demand.
   *
   *  Server offsets refer to the source JSONL, not this serialized mirror.
   *  Locate the preceding local row by its stored source offset, then read a
   *  bounded byte window in the host process. */
  readRange(beforePos: number, count: number): Promise<unknown[]> {
    return new MirrorRange(this.file).readRange(beforePos, count)
  }

  async readTail(maxRecords: number, keep?: (row: { type?: unknown }) => boolean): Promise<unknown[]> {
    if (this.resetting) return []
    const epoch = this.resetEpoch
    const rows = await readMirrorTail(this.file, maxRecords, fileQueues.has(this.file), keep)
    return epoch === this.resetEpoch ? rows : []
  }

  async readSince(since: number, keep: (row: { type?: unknown }) => boolean): Promise<unknown[]> {
    if (this.resetting) return []
    const epoch = this.resetEpoch
    const rows = await readMirrorSince(this.file, since, keep)
    return epoch === this.resetEpoch ? rows : []
  }

  /** The server says its file is a different one (compaction rewrote it). Start
   *  over rather than extend something that is no longer a prefix. */
  async reset(): Promise<void> {
    if (this.closed) return this.queue
    return this.enqueue(async () => {
      this.resetEpoch++
      this.resetting = true
      this.readingCursor = undefined
      try {
        await this.closeStream()
        this.cursor = null
        this.kept = undefined
        await transcriptStorage().remove(this.file)
        await transcriptStorage().remove(this.sidecar)
      } finally { this.resetting = false }
      // A fresh file: an earlier stop no longer describes it.
      this.state = 'ok'
      this.error = undefined
    })
  }

  /** A session of the chat ended with it: the next one writes with an instance of its own. */
  get ended(): boolean { return this.closed }

  /** Final: after the writes accepted before it, flush the cursor and end the
   *  stream. Nothing is written by this instance afterwards. */
  close(): Promise<void> {
    if (this.closed) return this.queue
    this.closed = true
    return this.enqueue(() => this.closeStream())
  }

  protected async closeStream(): Promise<void> {
    // A sidecar that still waits is written on close: the cursor must not be lost.
    if (this.sidecarTimer) {
      clearTimeout(this.sidecarTimer)
      this.sidecarTimer = null
      await this.writeSidecar().catch(() => { /* best effort */ })
    }
    const s = this.stream
    this.stream = null
    if (!s) return
    await new Promise<void>((resolve) => { s.end(() => { resolve() }) })
  }

  protected sidecarTimer: ReturnType<typeof setTimeout> | null = null

  /** Writes the sidecar about once a second: the cursor moves often, the disk should not. */
  protected scheduleSidecar(): void {
    if (this.sidecarTimer) return
    this.sidecarTimer = setTimeout(() => {
      this.sidecarTimer = null
      void this.writeSidecar().catch(() => { /* best effort */ })
    }, 1000)
  }

  protected async writeSidecar(): Promise<void> {
    if (!this.cursor) return
    const size = await transcriptStorage().size(this.file).catch(() => null)
    const body: Sidecar = { v: 3, ...this.cursor, ...(size !== null ? { size } : {}) }
    // Write-then-rename: a torn sidecar would be read as a valid cursor and send
    // us asking for the wrong offset.
    const tmp = `${this.sidecar}.tmp`
    await transcriptStorage().writeText(tmp, JSON.stringify(body))
    await transcriptStorage().rename(tmp, this.sidecar)
  }
}
