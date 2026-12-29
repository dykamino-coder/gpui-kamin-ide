import { endsCompaction } from '../session/compaction-progress.js'
import { appendStreamingText, STREAM_STUB_TTL_MS, type StreamingTextDelta } from '../session/streaming-delta.js'

type Stream = {
  message?: { id?: string; content?: unknown }
  __imageGeneration?: boolean
  __compaction?: boolean
  __streaming?: boolean
}
type Slot = { entry: Stream; updated: number; withheld: boolean; shared: boolean }

// Queued frames may be serialized later. Detach only the blocks a delta
// can mutate, once after publishing a snapshot, never for each token.
function writableStream(entry: Stream): Stream {
  const content = entry.message?.content
  if (typeof content === 'string') return { ...entry }
  if (!Array.isArray(content)) return entry
  const blocks = content.map(b => b?.type === 'text' || b?.type === 'thinking' ? { ...b } : b)
  return { ...entry, message: { ...entry.message, content: blocks } }
}
type ImageProgress = { __imageGeneration: true; __streaming: boolean }

// Ordinary streams expire by idle time. Only compaction markers have no
// deadline, so cap those separately without losing another answer's base.
const MAX_COMPACTIONS = 16

/** The two hosts replay the same pending turns, in opening order. A tab that
 * was merely hidden only needs streams that changed while it was away. */
export class LiveStreamCache {
  private readonly pending = new Map<string, Slot>()
  imageProgress: ImageProgress | null = null
  private imageWithheld = false
  private timer?: ReturnType<typeof setTimeout>

  // One wake-up per tab, even when every token extends the deadline.
  private scheduleSweep(delay: number): void {
    this.timer = setTimeout(() => {
      this.timer = undefined
      const now = Date.now()
      let next = Infinity
      for (const [id, slot] of this.pending) {
        if (slot.entry.__compaction) continue
        const remaining = slot.updated + STREAM_STUB_TTL_MS + 1 - now
        if (remaining <= 0) this.pending.delete(id)
        else next = Math.min(next, remaining)
      }
      if (next !== Infinity) this.scheduleSweep(next)
    }, delay)
    // A Node timer must not keep the host alive; other runtimes have no unref.
    ;(this.timer as { unref?: () => void }).unref?.()
  }

  set(entry: Stream, muted: boolean): void {
    if (entry.__imageGeneration) {
      // Keep the stop marker too: a returning page may still show the animation.
      this.imageProgress = { __imageGeneration: true, __streaming: entry.__streaming === true }
      this.imageWithheld = muted
      return
    }
    const id = entry.message?.id
    if (!id) return
    if (!entry.__streaming) {
      this.pending.delete(id)
      if (!this.pending.size) this.clearText()
      return
    }
    const now = Date.now()
    if (entry.__compaction && !this.pending.has(id) && this.pending.size >= MAX_COMPACTIONS) {
      const markers = [...this.pending].filter(([, slot]) => slot.entry.__compaction)
      if (markers.length >= MAX_COMPACTIONS) this.pending.delete(markers[0]![0])
    }
    this.pending.set(id, { entry, updated: now, withheld: muted, shared: !muted })
    if (!entry.__compaction && !this.timer) this.scheduleSweep(STREAM_STUB_TTL_MS + 1)
  }

  append(delta: StreamingTextDelta, muted: boolean): void {
    const slot = this.pending.get(delta.msgId)
    const now = Date.now()
    if (!slot || now - slot.updated > STREAM_STUB_TTL_MS) return
    if (slot.shared) {
      slot.entry = writableStream(slot.entry)
      slot.shared = false
    }
    if (!appendStreamingText(slot.entry, delta)) return
    slot.updated = now
    if (muted) slot.withheld = true
  }

  reconcile(entries: readonly { type?: string; subtype?: string; isCompactSummary?: boolean }[]): void {
    // A missed final marker must not revive compaction on the next replay.
    for (const [id, slot] of this.pending) {
      if (!slot.entry.__compaction) continue
      if (!entries.some(endsCompaction)) return
      this.pending.delete(id)
    }
  }

  // A new connection replays its own active progress. A refusal while
  // offline produces no transcript boundary to invalidate the old marker.
  clearCompaction(): void {
    for (const [id, slot] of this.pending) {
      if (slot.entry.__compaction) this.pending.delete(id)
    }
  }

  clearText(): void {
    this.pending.clear()
    clearTimeout(this.timer)
    this.timer = undefined
  }

  snapshot(): Stream[] {
    return this.collect(false)
  }

  takeWithheld(): Stream[] {
    return this.collect(true)
  }

  private collect(withheldOnly: boolean): Stream[] {
    const entries: Stream[] = []
    const cutoff = Date.now() - STREAM_STUB_TTL_MS
    for (const [id, slot] of this.pending) {
      if (!slot.entry.__compaction && slot.updated < cutoff) {
        this.pending.delete(id)
        continue
      }
      if (!withheldOnly || slot.withheld) {
        slot.shared = true
        entries.push(slot.entry)
      }
      if (withheldOnly) slot.withheld = false
    }
    if (this.imageProgress && (!withheldOnly || this.imageWithheld)) entries.push(this.imageProgress)
    if (withheldOnly) this.imageWithheld = false
    return entries
  }
}
