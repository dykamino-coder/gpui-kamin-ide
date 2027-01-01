import { byteLength, transcriptStorage } from './transcript-storage.js'
import { MAX_APPEND_GAP_BYTES, contiguous, newestRun, uuidProof } from './mirror-records.js'
import { TranscriptMirrorIO } from './transcript-mirror-io.js'
export type { MirrorCursor, MirrorState } from './mirror-records.js'

interface MirrorRow { _pos?: number; _posEnd?: number; uuid?: string }

export class TranscriptMirror extends TranscriptMirrorIO {
  /** Append records as they arrive. Never rewrites the file: an append-only
   *  mirror can be resumed after a crash, a rewritten one cannot. The exception
   *  is a hole before them: then `held`, what the host has in memory, takes the
   *  place of the copy. Without it the copy ended there for good, and a chat
   *  without a connection showed that end after a restart. */
  append(records: readonly MirrorRow[], head: string, held?: () => readonly MirrorRow[]): Promise<void> {
    if (records.length === 0 || this.closed || this.state !== 'ok') return this.queue
    // Serialized once, here: the size bounds what may wait for the disk.
    const lines = records
      .filter((r) => typeof r._pos === 'number')
      .map((r) => ({ r, line: JSON.stringify(r) }))
    const bytes = lines.reduce((sum, { line }) => sum + byteLength(line) + 1, 0)
    if (this.pendingBytes + bytes > this.maxPendingBytes) {
      // The disk is slower than the stream. Stop at the cursor instead of
      // queueing without limit; the next resume fetches the rest from it.
      this.stop('behind', `more than ${this.maxPendingBytes} bytes waiting for disk`)
      return this.queue
    }
    this.pendingBytes += bytes
    const { memory } = this
    return this.enqueue(async () => {
      try {
        if (this.state === 'failed') return
        if (await this.appendNow(lines, head) || !held) return
        if (await this.takeOver(held(), head)) this.kept = undefined
      } finally {
        this.pendingBytes -= bytes
        if (memory !== this.memory) this.kept = this.cursor?.pos
      }
    })
  }

  /** False when a hole kept some of them out. */
  private async appendNow(lines: { r: MirrorRow; line: string }[], head: string): Promise<boolean> {
      // Only bytes BEYOND the cursor. Every resume replays the whole history
      // again, and appending it unfiltered duplicated the transcript per
      // resume — a real mirror was measured at 460MB for a ~20k-entry session,
      // and the disk churn of rewriting megabytes on every boot-time warm-pool
      // resume was a big part of the extension host's startup stall.
      // An instance that starts goes on from what the one before it wrote.
      const cur = (await this.readCursor())?.pos ?? 0
      const sorted = lines
        .filter(({ r }) => r._pos! >= cur)
        .sort((a, b) => a.r._pos! - b.r._pos!)
      // Contiguity: append only the run that continues the cursor, record by
      // record. A record far past the previous one's end means records between
      // them are missing (an out-of-order replay batch, a gap inside a live
      // batch); writing past it would move the cursor over a hole that the
      // `_pos >= cursor` filter then cuts off for good. The missing range
      // arrives later or is fetched from the cursor on the next resume. A small
      // gap is allowed: the server skips torn lines silently (bytes, not MBs).
      const fresh: typeof sorted = []
      let end = cur
      for (const item of sorted) {
        if (item.r._pos! - end > MAX_APPEND_GAP_BYTES) break
        fresh.push(item)
        end = item.r._posEnd ?? item.r._pos! + byteLength(item.line) + 1
      }
      const whole = fresh.length === sorted.length
      if (fresh.length === 0) return whole
      this.stream ??= this.openStream()
      const stream = this.stream
      const payload = fresh.map(({ line }) => line).join('\n') + '\n'
      await new Promise<void>((resolve, reject) => {
        stream.write(payload, (err) => { err ? reject(err) : resolve() })
      })
      // The last one WRITTEN (`fresh` is sorted by _pos), not the last of the
      // batch: an old tail that was filtered out must not set the cursor.
      const written = fresh.map(({ r }) => r)
      const last = written[written.length - 1]!
      // The cursor is the boundary just PAST the last record (`_posEnd`), never
      // its start + 1: that lands one byte inside the record, and the server
      // then resumes mid-line and streams a truncated first record. Verified on
      // a real 30 971-record transcript — the off-by-one produced 10 972 records
      // where 10 971 were due, with no duplicate and no gap to give it away.
      //
      // A record without `_posEnd` (an older server) leaves the cursor where it
      // was: better to re-fetch a little than to resume from a guess.
      // The cursor advances only AFTER the bytes are handed to the stream, so a
      // crash leaves us claiming less than we hold — never more.
      this.cursor = {
        head,
        pos: last._posEnd ?? this.cursor?.pos ?? 0,
        ...uuidProof(written, this.cursor),
      }
      // Not for EVERY batch: a replay would do hundreds of writeFile+rename
      // pairs. The cursor in memory is always current; a sidecar one second
      // behind only asks for a little more after a restart.
      this.scheduleSidecar()
      return whole
  }

  /** Replace the mirror with a clean, in-FILE-ORDER copy of `records`.
   *
   *  Called at replay-complete with the full replayed history. It exists because
   *  the append path only runs once the file's identity (head) is known, which
   *  the server sends at replay-complete — so a RESUMED session's history (which
   *  streamed before that) was never mirrored, and the windowed store could evict
   *  it with no way to scroll it back. This writes that history down in one shot.
   *
   *  Sorted by `_pos`: the historical replay arrives newest-batch-first and out
   *  of order, but the mirror must be a valid prefix of the server file for
   *  `readRange` (which seeks by byte offset) to work. Fresh write, not append —
   *  a one-time reconciliation, after which live growth appends normally. The
   *  windowed store never asks for more than SCROLL_UP_MAX (< the ~20k cache this
   *  is fed), so capping the mirror to the cache costs the reader nothing. */
  async rewriteInOrder(records: readonly MirrorRow[], head: string): Promise<void> {
    if (!records.some((r) => typeof r._pos === 'number') || this.closed || this.state === 'failed') return this.queue
    const { memory } = this
    return this.enqueue(async () => {
      if (this.state !== 'failed' && await this.takeOver(records, head)) this.kept = undefined
      if (memory !== this.memory) this.kept = this.cursor?.pos
    })
  }

  /** True when the copy has nothing but `records` now. */
  private async takeOver(records: readonly MirrorRow[], head: string): Promise<boolean> {
    // Dedup by uuid while ordering — a duplicate delivery upstream must not
    // become two lines on disk (which would double the message on scroll-up).
    const byUuid = new Map<string, MirrorRow>()
    const noUuid: MirrorRow[] = []
    for (const r of records) {
      if (typeof r._pos !== 'number') continue
      if (r.uuid) byUuid.set(r.uuid, r); else noUuid.push(r)
    }
    // Source positions preserve final replies with absent or skewed timestamps.
    const ordered = newestRun([...byUuid.values(), ...noUuid].sort(
      (a, b) => (a._pos ?? 0) - (b._pos ?? 0),
    ))
    const last = ordered.at(-1)
    if (!last) return false
    // Preserve earlier cached pages when the server identity still matches and
    // nothing is missing between them and these. A different identity replaces
    // the snapshot instead of mixing files, and so does a hole: the end of the
    // chat is what a person looks for, the server has the pages before.
    const existing = await this.readCursor()
    if (existing?.head === head) {
      const fresh = contiguous(ordered.filter((r) => r._pos! >= Math.max(existing.pos, (existing.lastPos ?? -1) + 1)), existing.pos)
      if (fresh.length > 0) {
        await this.closeStream()
        await transcriptStorage().appendText(this.file, fresh.map((r) => JSON.stringify(r)).join('\n') + '\n')
        this.cursor = { head, pos: fresh.at(-1)!._posEnd ?? existing.pos, ...uuidProof(fresh, existing) }
        await this.writeSidecar()
        return false
      }
      if (ordered[0]!._pos! - existing.pos <= MAX_APPEND_GAP_BYTES) return false
    }
    await this.closeStream() // drop any append stream — we're initialising the file
    const payload = ordered.map((r) => JSON.stringify(r)).join('\n') + '\n'
    await transcriptStorage().writeText(this.file, payload) // fresh, in order
    this.cursor = { head, pos: last._posEnd ?? 0, ...uuidProof(ordered) }
    await this.writeSidecar()
    return true
  }
}
