// A post belongs to one document; only its JavaScript ACK confirms delivery.
import { randomUUID } from "node:crypto"
import { WebviewDocumentState, type DocumentFailure } from "./webview-document-state.js"
import { refusedLog, transportLog } from "./webview-transport-log.js"
import type { Broadcast } from "./webview-types.js"

export interface PostTarget { owner: string; document: string; sequence: number }
interface Post extends PostTarget {
  id: string; msg: unknown; bytes: number; sent: boolean
  settle: (accepted: boolean) => void
  done: Promise<boolean>
  timer: ReturnType<typeof setTimeout>
}
interface Barrier { terminal?: boolean; after: number; bytes: number; run: () => unknown; waiting?: boolean }
const MAX_MESSAGE_BYTES = 1_048_576
const MAX_PENDING_BYTES = 16_777_216
const MAX_OWNER_BYTES = 4_194_304
const MAX_FRAME_POSTS = 8
const MAX_FRAME_BYTES = 12_288
const MAX_PENDING_POSTS = 512
const ACK_DEADLINE_MS = 10_000
const CONTROL_RETRY_MS = 250
const MAX_CONTROL_BYTES = 33_554_432
const MAX_PUBLICATION_BYTES = 134_217_728
const MAX_OWNER_PUBLICATION_BYTES = 67_108_864

export class WebviewPostQueue {
  private readonly pending = new Set<Post>()
  private readonly barriers = new Map<string, Barrier[]>()
  private flushTimer: ReturnType<typeof setImmediate> | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private readonly blocked = new Set<string>()
  private readonly documents = new WebviewDocumentState()
  private sequence = 0
  private readonly lifetime = randomUUID()
  private bytes = 0
  private controlBytes = 0
  private controlCount = 0

  constructor(private readonly broadcast: Broadcast) {}

  /** Forced revocation is independent of admission for extension publications. */
  revoke(channel: string, payload: unknown): void {
    try {
      const result = this.broadcast(channel, payload)
      if (result === false) throw new Error("no shell recipient")
      if (result instanceof Promise) void result.then(accepted => {
        if (accepted === false) transportLog.error("[webview] forced revocation failed: no shell recipient")
      }, (error: unknown) => { transportLog.error("[webview] forced revocation failed", error) })
    } catch (error) { transportLog.error("[webview] forced revocation recipient unavailable", error) }
  }

  enqueue(id: string, msg: unknown, owner = id, document: string = this.lifetime): Promise<boolean> {
    const failed = this.documents.failure(owner, document)
    if (failed) {
      // Every post to that document is refused: the first says why, later ones
      // are counted and said at 10, 100, 1000... so a page that keeps asking
      // shows in the log without flooding it.
      const refused = ++failed.refused
      if (/^10*$/.test(String(refused))) {
        refusedLog(id, owner, document, `document failed: ${failed.reason}`, refused > 1 ? { refused } : {})
      }
      return Promise.resolve(false)
    }
    let bytes: number
    try { bytes = Buffer.byteLength(JSON.stringify(msg), "utf8") }
    catch (error) {
      refusedLog(id, owner, document, `not serializable: ${error instanceof Error ? error.message : String(error)}`)
      return Promise.resolve(false)
    }
    let ownerBytes = 0
    for (const post of this.pending) if (post.owner === owner) ownerBytes += post.bytes
    if (bytes > MAX_MESSAGE_BYTES || this.bytes + bytes > MAX_PENDING_BYTES ||
        ownerBytes + bytes > MAX_OWNER_BYTES || !this.hasCapacity(owner, bytes)) {
      transportLog.warn("[webview] post rejected: pending message quota", id)
      return Promise.resolve(false)
    }
    let settle!: (accepted: boolean) => void
    const done = new Promise<boolean>(resolve => { settle = resolve })
    const post: Post = { id, owner, document, sequence: ++this.sequence, msg, bytes, done, settle, sent: false,
      timer: setTimeout(() => {
        transportLog.warn("[webview] post acceptance uncertain: ACK deadline", id, post.sequence)
        this.finish(post, false)
        this.release(owner)
      }, ACK_DEADLINE_MS) }
    post.timer.unref()
    this.pending.add(post)
    this.bytes += bytes
    this.schedule()
    return done
  }

  private hasCapacity(owner: string, bytes: number): boolean {
    let owned = 0
    for (const post of this.pending) if (post.owner === owner) owned += post.bytes
    for (const barrier of this.barriers.get(owner) ?? []) owned += barrier.bytes
    return this.pending.size + this.controlCount < MAX_PENDING_POSTS &&
      this.bytes + this.controlBytes + bytes <= MAX_PUBLICATION_BYTES &&
      owned + bytes <= MAX_OWNER_PUBLICATION_BYTES
  }

  acknowledge(id: string, target: PostTarget, accepted: boolean): void {
    for (const post of this.pending) {
      if (post.sent && post.id === id && post.owner === target.owner && post.document === target.document &&
          post.sequence === target.sequence) {
        // The shell logs its own reason ([wv:delivery-rejected]); the page refuses
        // a post for another document or over its queue.
        if (!accepted) refusedLog(id, post.owner, post.document, "refused by the shell or the page", { sequence: post.sequence })
        this.finish(post, accepted)
      }
    }
    this.release(target.owner)
  }

  revive(owner: string, document: string): void { this.documents.revive(owner, document) }
  loadDocument(owner: string, document: string, epoch: number): boolean { return this.documents.loaded(owner, document, epoch) }
  acceptsFailure(owner: string, document: string, epoch?: number): boolean { return this.documents.acceptsFailure(owner, document, epoch) }

  failDocument(owner: string, document: string, reason: DocumentFailure, epoch?: number): boolean {
    if (!this.documents.fail(owner, document, reason, epoch)) return false
    for (const post of this.pending) {
      if (post.owner === owner && post.document === document) this.finish(post, false)
    }
    this.release(owner)
    return true
  }

  private finish(post: Post, accepted: boolean): void {
    if (!this.pending.delete(post)) return
    clearTimeout(post.timer)
    this.bytes -= post.bytes
    post.settle(accepted)
  }

  private eligible(post: Post): boolean {
    const barrier = this.barriers.get(post.owner)?.[0]
    return !post.sent && (!barrier || post.sequence <= barrier.after)
  }

  private schedule(): void {
    const readyControl = [...this.barriers].some(([owner, controls]) => {
      const first = controls[0]
      return first && !first.waiting && !this.blocked.has(owner) && ![...this.pending].some(post => post.owner === owner && post.sequence <= first.after)
    })
    if (this.flushTimer || (!readyControl && ![...this.pending].some(post => this.eligible(post)))) return
    this.flushTimer = setImmediate(() => {
      this.flushTimer = null
      this.sendOneFrame()
      for (const owner of this.barriers.keys()) this.release(owner)
      this.schedule()
    })
  }

  private sendOneFrame(): void {
    const batch: Post[] = []
    let bytes = 0
    for (const post of this.pending) {
      if (!this.eligible(post)) continue
      if (batch.length >= MAX_FRAME_POSTS || (batch.length > 0 && bytes + post.bytes > MAX_FRAME_BYTES)) break
      post.sent = true; batch.push(post); bytes += post.bytes
    }
    if (!batch.length) return
    const groups: { ids: string[]; msg: unknown; owners: Record<string, string>; targets: Record<string, PostTarget> }[] = []
    for (const post of batch) {
      // Adjacent fan-out shares one payload without reordering a recipient.
      let group = groups.at(-1)
      if (!group || group.msg !== post.msg || group.ids.includes(post.id)) {
        group = { ids: [], msg: post.msg, owners: {}, targets: {} }
        groups.push(group)
      }
      group.ids.push(post.id)
      group.owners[post.id] = post.owner
      group.targets[post.id] = { owner: post.owner, document: post.document, sequence: post.sequence }
    }
    const reject = (error: unknown): void => {
      for (const post of batch) this.finish(post, false)
      for (const owner of new Set(batch.map(post => post.owner))) this.release(owner)
      transportLog.error("[webview] post broadcast failed", error)
    }
    try {
      const result = this.broadcast("kamin:webview:post", { batch: groups })
      if (result === false) reject(new Error("no shell recipient"))
      else if (result instanceof Promise) void result.then(accepted => {
        if (accepted === false) reject(new Error("no shell recipient"))
      }, reject)
    } catch (error) { reject(error) }
  }

  /** Extension controls wait for preceding posts of this recipient only.
   * A deadline releases uncertain posts; neither a neighbor nor the host waits. */
  broadcastAfterPosts(channel: string, payload: unknown, terminal = false): void {
    const address = payload as { id?: string; owner?: string } | null
    const owner = address?.owner ?? address?.id
    if (!owner) { this.broadcast(channel, payload); return }
    // Reserve an immutable wire snapshot before the caller mutates local state.
    // Controls have their own per-item ceiling: HTML is not a postMessage body.
    const wire = JSON.stringify(payload)
    const bytes = Buffer.byteLength(wire, "utf8")
    // A modal has one terminal frame. It must remain ordered, even when a
    // different page consumes all post slots. Limit the extra state updates.
    const reserved = channel === "kamin:webview:modal" && bytes <= 4096 &&
      this.pending.size + this.controlCount < MAX_PENDING_POSTS + 32
    if (bytes > MAX_CONTROL_BYTES || !(terminal || reserved || this.hasCapacity(owner, bytes))) {
      throw new RangeError("KaminIDE webview publication capacity exceeded")
    }
    const snapshot: unknown = JSON.parse(wire)
    const barriers = this.barriers.get(owner) ?? []
    barriers.push({ terminal, after: this.sequence, bytes, run: () => this.broadcast(channel, snapshot) })
    this.controlBytes += bytes
    this.controlCount++
    this.barriers.set(owner, barriers)
    this.release(owner)
    this.schedule()
  }

  private release(owner: string): void {
    const barriers = this.barriers.get(owner)
    let released = 0
    while (barriers?.length && !this.blocked.has(owner) && released++ < MAX_FRAME_POSTS) {
      const barrier = barriers[0]
      if (!barrier || barrier.waiting) break
      if ([...this.pending].some(post => post.owner === owner && post.sequence <= barrier.after)) break
      try {
        const result = barrier.run()
        if (result === false) throw new Error("no shell recipient")
        if (result instanceof Promise) {
          barrier.waiting = true
          void result.then(accepted => {
            if (this.barriers.get(owner)?.[0] !== barrier) return
            barrier.waiting = false
            if (accepted === false) { this.blocked.add(owner); this.retry(); return }
            if (barrier.terminal) this.documents.delete(owner)
            barriers.shift(); this.controlBytes -= barrier.bytes; this.controlCount--
            this.release(owner)
          }, (error: unknown) => {
            if (this.barriers.get(owner)?.[0] !== barrier) return
            barrier.waiting = false; this.blocked.add(owner); this.retry()
            transportLog.error("[webview] control retained for reconnect", error)
          })
          break
        }
        if (barrier.terminal) this.documents.delete(owner)
        barriers.shift()
        this.controlBytes -= barrier.bytes
        this.controlCount--
      } catch (error) {
        this.blocked.add(owner)
        transportLog.error("[webview] control retained for reconnect", error)
        this.retry()
      }
    }
    if (!barriers?.length) this.barriers.delete(owner)
    this.schedule()
  }

  private retry(): void {
    if (this.retryTimer) return
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      const owners = [...this.blocked]
      this.blocked.clear()
      for (const owner of owners) this.release(owner)
      this.schedule()
    }, CONTROL_RETRY_MS)
    this.retryTimer.unref()
  }

  /** User close cancels immediately, including posts already in flight. */
  purge(owner: string): void {
    this.documents.delete(owner)
    for (const post of this.pending) if (post.owner === owner) this.finish(post, false)
    for (const barrier of this.barriers.get(owner) ?? []) {
      this.controlBytes -= barrier.bytes
      this.controlCount--
    }
    this.barriers.delete(owner)
    this.blocked.delete(owner)
    if (!this.blocked.size && this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
  }
}
