// Ordered, paced delivery to one view of the host (a browser socket or a
// KaminIDE webview; BridgeHost keeps one per attached view): a snapshot or
// catch-up is produced frame by frame as the transport takes it, and live
// events queue behind it in order.
// Only snapshot frames are paced: a live frame's delivery may legitimately wait
// on the page (an invoke reply held for a human), so it never holds the window.
// Neither do snapshots hold the host's thread (send-slices.ts), and their small
// frames share a message where the page reads that (frame-packs.ts).
import { PACK_CHARS, packOf } from '@kamin/bridge-contracts/message-parts'
import type { HostFrame } from '@kamin/bridge-contracts/workspace-protocol'
import { leftAfter } from './frame-packs.js'
import { sendSlices } from './send-slices.js'

/** Snapshot frames handed to the transport and not yet written out. */
export const SEND_WINDOW = 8
/** Live frames waiting behind a stalled view. Past this the view is not
 * keeping up: the rest goes to the transport, whose bounded buffer ends it. */
export const MAX_WAITING = 4096
/** Budget for the UTF-8 entries array. A single oversized record travels alone. */
export const FRAME_BUDGET = 4 * 1024 * 1024
// Fit the default getViewSnapshot window in one render when its bytes allow.
export const FRAME_ENTRIES = 200

type Waiting = { frame: HostFrame; done: (ok: boolean) => void } | {
  frames: Iterator<HostFrame>
  each?: (ok: boolean) => void
  current?: () => boolean
}
type Item = { frame: HostFrame; done?: (ok: boolean) => void; each?: (ok: boolean) => void; current?: () => boolean }

export class ViewOutbox {
  private waiting: Waiting[] = []
  private live = 0
  private inFlight = 0
  private closed = false
  /** A snapshot frame already produced that did not fit into the last pack. */
  private ahead: Item | undefined
  private woken = false
  private readonly resume = (): void => { this.pump() }

  /** `packs`: whether the view reads packed frames now. */
  constructor(private deliver: (frame: HostFrame) => Promise<boolean>, private packs: () => boolean = () => false) {}

  /** Resolves when the transport took the frame (false after close). */
  post(frame: HostFrame): Promise<boolean> {
    if (this.closed) return Promise.resolve(false)
    if (!this.waiting.length && !this.ahead) return this.deliver(frame).catch(() => false)
    return new Promise(done => {
      this.waiting.push({ frame, done })
      if (++this.live > MAX_WAITING) this.flush()
      else this.pump()
    })
  }

  /** A lazily produced sequence (a snapshot); later posts wait behind it.
   *  `each` hears whether the transport took each of its frames. When a
   *  snapshot is superseded, discard the unsent tail before posting it. */
  stream(frames: Iterable<HostFrame>, each?: (ok: boolean) => void, current?: () => boolean): void {
    if (this.closed) return
    this.waiting.push({ frames: frames[Symbol.iterator](), each, current })
    if (!this.packs()) return this.pump()
    // A catch-up is put here frame by frame in one go: its pack is made after that.
    if (this.woken) return
    this.woken = true
    queueMicrotask(() => { this.woken = false; this.pump() })
  }

  close(): void {
    this.closed = true
    for (const item of this.waiting.splice(0)) if ('done' in item) item.done(false)
    this.live = 0
    this.ahead = undefined
  }

  /** `snapshot`: only a snapshot's frame, not a live one behind it. */
  private next(snapshot = false): Item | undefined {
    const ahead = this.ahead
    this.ahead = undefined
    if (ahead && (!ahead.current || ahead.current())) return ahead
    while (this.waiting.length) {
      const head = this.waiting[0]
      if ('frame' in head) {
        if (snapshot) return undefined
        this.waiting.shift()
        this.live--
        return head
      }
      if (head.current && !head.current()) { this.waiting.shift(); continue }
      const step = head.frames.next()
      if (!step.done) return { frame: step.value, each: head.each, current: head.current }
      this.waiting.shift()
    }
    return undefined
  }

  /** `first` with the small snapshot frames right behind it. */
  private packed(first: Item): Item {
    if (first.done || !this.packs()) return first
    let left = leftAfter(first.frame, PACK_CHARS)
    if (left < 0) return first
    const items = [first]
    for (let item = this.next(true); item; item = this.next(true)) {
      left = leftAfter(item.frame, left)
      if (left < 0) { this.ahead = item; break }
      items.push(item)
    }
    if (items.length === 1) return first
    return { frame: { ...packOf(items.map(item => item.frame)) }, each: ok => { for (const item of items) item.each?.(ok) } }
  }

  private send(item: Item): void {
    const delivered = this.deliver(item.frame).catch(() => false)
    if (item.done) { void delivered.then(item.done); return }
    this.inFlight++
    void delivered.then(ok => {
      this.inFlight--
      item.each?.(ok)
      this.pump()
    })
  }

  private pump(): void {
    while (!this.closed && this.inFlight < SEND_WINDOW && (this.waiting.length || this.ahead)) {
      if (!sendSlices.take(this.resume)) return
      const item = this.next()
      if (!item) return
      this.send(this.packed(item))
    }
  }

  private flush(): void {
    for (let item = this.next(); item && !this.closed; item = this.next()) this.send(item)
  }
}

/** Splits entries into frames by count and by serialized size. */
export function* entryFrames(entries: readonly unknown[], frame: (slice: unknown[]) => HostFrame): Generator<HostFrame> {
  let slice: unknown[] = []
  let bytes = 2 // array brackets
  for (const entry of entries) {
    const size = Buffer.byteLength(JSON.stringify(entry) ?? 'null')
    if (slice.length && (slice.length >= FRAME_ENTRIES || bytes + 1 + size > FRAME_BUDGET)) {
      yield frame(slice)
      slice = []
      bytes = 2
    }
    bytes += size + (slice.length ? 1 : 0)
    slice.push(entry)
  }
  if (slice.length) yield frame(slice)
}
