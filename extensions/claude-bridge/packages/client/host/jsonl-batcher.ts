// Sends journal entries to the page in batches.
//
// Bursts of JSONL entries (one IPC per server chunk) were flooding the
// renderer at ~125/sec during active sessions and causing frame drops.
// We coalesce every arriving entry for up to BATCH_MS, then flush once
// per tab with a single IPC. Subagent entries keyed by agentId/name are
// batched in their own queues so they stay separated.

import type { WindowPort } from '../session/tab-ports.js'

const BATCH_MS = 50
/** How long a replaced transcript stays in view while its replacement is on the way. */
const REPLACEMENT_MS = 1_000

import { EntryQueue } from './jsonl-entry-queue.js'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
export { MAX_ENTRIES_PER_IPC } from './jsonl-entry-queue.js'

interface SubagentSlot {
  agentName: string
  agentId?: string | undefined
  entries: EntryQueue
}

export class JsonlBatcher {
  // Background (warm-pool) tab: its transcript is cached extension-side but NOT
  // forwarded live — a boot-time warm pool replaying several sessions at once
  // saturated the host→shell pipe with multi-MB frames for tens of seconds and
  // control messages (tab:switched) queued behind them. The webview pulls the
  // cache on demand when the tab is first shown (JsonlViewer's empty-store
  // replay request), so nothing is lost — only the unwatched firehose.
  private muted = false
  // Count only. The cache already holds the rows. A replay or a subagent
  // needs the full catch-up, even when it arrived between two live batches.
  private withheld = 0
  private mainBatch = new EntryQueue()
  // Two distinct timers, and `drainTimer !== null` IS "a drain is in flight" —
  // an explicit `draining` flag drifted out of sync with the timer it described.
  private mainTimer: ReturnType<typeof setTimeout> | null = null   // BATCH_MS coalescing window
  private drainTimer: ReturnType<typeof setTimeout> | null = null  // yield between chunks
  private subagentBatch = new Map<string, SubagentSlot>()
  private subagentTimer: ReturnType<typeof setTimeout> | null = null
  // Continuation of an in-flight `drainMainThen`. Held here (not captured in the
  // step closure) so flushMain/clear can RUN or drop it deterministically — an
  // orphaned continuation means the replay's trailing sends never happen.
  private pendingAfter: (() => void) | null = null

  /** The wipe that goes out with the first row of a replacement. */
  private wipe: (() => void) | null = null
  private wipeTimer: ReturnType<typeof setTimeout> | null = null

  constructor(private window: WindowPort, private tabId: string) {}

  /** The rows from here on replace the ones the views show. `wipe` tells the
   *  views so together with the first of them, not one batch earlier: in
   *  between the chat would be empty. Without a row it goes out alone. */
  replaceMain(wipe: () => void): void {
    this.clear()
    if (this.muted) { wipe(); return }
    this.wipe = wipe
    this.wipeTimer = setTimeout(() => this.sendWipe(), REPLACEMENT_MS)
  }

  private sendWipe(): void {
    const wipe = this.wipe
    this.dropWipe()
    if (wipe && !this.window.isDestroyed()) wipe()
  }

  private dropWipe(): void {
    this.wipe = null
    if (this.wipeTimer) clearTimeout(this.wipeTimer)
    this.wipeTimer = null
  }

  /** Toggle background mode (see `muted`). Un-muting does NOT replay what was
   *  dropped — the webview's activation-time replay request serves the cache. */
  setMuted(muted: boolean): void {
    if (muted) this.sendWipe()
    this.muted = muted
  }

  get missedMainRows(): number { return this.withheld }
  /** Rows of the chat wait for their batch. */
  get holdsMainRows(): boolean { return this.mainBatch.length > 0 }

  takeWithheld(): boolean {
    const withheld = this.withheld
    this.withheld = 0
    return withheld > 0
  }

  queueMain(entries: readonly unknown[], replay = false): void {
    if (entries.length === 0) return
    if (this.muted) {
      this.withheld = replay ? Infinity : this.withheld + entries.length
      return
    }
    // Appending while a drain is in flight is safe AND keeps order: the drain
    // takes from the FRONT, so late arrivals simply ride a later chunk. No new
    // timer while draining — the in-flight drain already picks them up.
    this.mainBatch.append(entries)
    if (this.mainTimer === null && this.drainTimer === null) {
      this.mainTimer = setTimeout(() => this.drainMain(), BATCH_MS)
    }
  }

  /** One bounded chunk onto the wire. False = window gone, nothing more to do. */
  private sendChunk(): boolean {
    if (this.window.isDestroyed()) { this.mainBatch = new EntryQueue(); return false }
    const chunk = this.mainBatch.take()
    this.sendWipe()
    if (chunk.length > 0) emitPageEvent(this.window.webContents, 'jsonl-entries', this.tabId, chunk)
    return true
  }

  /** Normal path: one chunk per turn, yielding so the renderer keeps pumping. */
  private drainMain(): void {
    this.mainTimer = null
    this.drainTimer = null
    if (!this.sendChunk()) return
    if (this.mainBatch.length > 0) this.drainTimer = setTimeout(() => this.drainMain(), 0)
  }

  /** Put everything queued on the wire NOW, in order, before the caller sends
   *  something else. `replayJsonlToRenderer` DEPENDS on that: it dumps its own
   *  snapshot on the next line, so anything still in flight must already be out
   *  or the two interleave (overlapping entries → dedup + scroll-pin confusion).
   *  This must therefore NOT no-op when a drain is already in flight — that was
   *  the bug: the leftover chunks kept trickling via the yield timer and landed
   *  AFTER the snapshot, which is exactly what the caller flushes to prevent.
   *  Chunking still holds (many bounded IPCs, never one huge one) — only the
   *  yield between them is given up, and this is a reload path, not a hot one. */
  flushMain(): void {
    if (this.mainTimer !== null) { clearTimeout(this.mainTimer); this.mainTimer = null }
    if (this.drainTimer !== null) { clearTimeout(this.drainTimer); this.drainTimer = null }
    while (this.mainBatch.length > 0) { if (!this.sendChunk()) break }
    this.sendWipe()
    // RUN a pending continuation rather than dropping it: this is how a second
    // replay starting mid-drain still emits the first one's trailing sends
    // (jsonl-status / tree / streaming-entry) BEFORE its own chunks. Dropping it
    // would strand the renderer in replay mode (replayComplete never sent).
    this.runPendingAfter()
  }

  private runPendingAfter(): void {
    const after = this.pendingAfter
    this.pendingAfter = null
    if (after) after()
  }

  /** Send `entries` in bounded, YIELDING chunks, then run `after`.
   *
   *  A whole cached transcript in one frame blocks the renderer in one task: 46
   *  MB took 191 ms just to parse, the 20k-row cap is about 169 MB and 985 ms.
   *
   *  Because the snapshot yields, whatever the caller sends next would overtake
   *  the chunks still draining: it must ride `after`, not the next line of the
   *  caller. */
  drainMainThen(entries: readonly unknown[], after: () => void): void {
    // A previous replay's continuation must not be lost — flush settles it.
    this.flushMain()
    this.mainBatch.append(entries)
    this.pendingAfter = after
    const step = (): void => {
      this.drainTimer = null
      if (!this.sendChunk()) { this.runPendingAfter(); return } // window gone: still settle
      if (this.mainBatch.length > 0) this.drainTimer = setTimeout(step, 0)
      else this.runPendingAfter()
    }
    step()
  }

  queueSubagent(cacheKey: string, agentName: string, agentId: string | undefined, entries: readonly unknown[]): void {
    if (entries.length === 0) return
    if (this.muted) { this.withheld = Infinity; return }
    const slot = this.subagentBatch.get(cacheKey) ?? { agentName, agentId, entries: new EntryQueue() }
    slot.entries.append(entries)
    this.subagentBatch.set(cacheKey, slot)
    if (this.subagentTimer === null) {
      this.subagentTimer = setTimeout(() => this.drainSubagent(), BATCH_MS)
    }
  }

  private sendSubagentChunk(): void {
    if (this.window.isDestroyed()) { this.subagentBatch.clear(); return }
    const next = this.subagentBatch.entries().next()
    if (next.done) return
    const [key, slot] = next.value
    const chunk = slot.entries.take()
    this.subagentBatch.delete(key)
    // Rotate a busy agent behind the others to avoid starving shorter replies.
    if (slot.entries.length) this.subagentBatch.set(key, slot)
    emitPageEvent(this.window.webContents, 'jsonl-subagent-entries', this.tabId, slot.agentName, chunk, slot.agentId)
  }

  private drainSubagent(): void {
    this.subagentTimer = null
    this.sendSubagentChunk()
    if (this.subagentBatch.size && !this.subagentTimer) this.subagentTimer = setTimeout(() => this.drainSubagent(), 0)
  }

  flushSubagent(): void {
    if (this.subagentTimer !== null) clearTimeout(this.subagentTimer)
    this.subagentTimer = null
    while (this.subagentBatch.size) this.sendSubagentChunk()
  }

  /** Drop in-flight batches — used on compaction so pre-compact entries
   *  don't leak into the new file's stream. */
  clear(): void {
    this.dropWipe()
    this.mainBatch = new EntryQueue()
    if (this.mainTimer) { clearTimeout(this.mainTimer); this.mainTimer = null }
    // Ends a drain in flight too: its next step would read the emptied batch.
    if (this.drainTimer) { clearTimeout(this.drainTimer); this.drainTimer = null }
    // A cleared batch has nothing left to announce — drop the continuation
    // instead of firing it over entries that no longer exist.
    this.pendingAfter = null
    this.subagentBatch.clear()
    if (this.subagentTimer) { clearTimeout(this.subagentTimer); this.subagentTimer = null }
  }
}
