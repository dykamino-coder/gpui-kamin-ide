// A post belongs to one document; only its JavaScript ACK confirms delivery.
import { randomUUID } from "node:crypto"
import { Console } from "node:console"
import type { Broadcast } from "./webview-types.js"

// Extensions may forward the global console to a webview. Transport failures
// must use an independent sink or a refused log recursively creates more posts.
const transportLog = new Console({ stdout: process.stderr, stderr: process.stderr })

export interface PostTarget { owner: string; document: string; sequence: number }
interface Post extends PostTarget {
  id: string; msg: unknown; bytes: number; sent: boolean
  settle: (accepted: boolean) => void
  done: Promise<boolean>
  timer: ReturnType<typeof setTimeout>
}
interface Barrier { after: number; run: () => void }
const MAX_MESSAGE_BYTES = 1_048_576
const MAX_PENDING_BYTES = 16_777_216
const MAX_OWNER_BYTES = 4_194_304
const MAX_FRAME_POSTS = 8
const MAX_FRAME_BYTES = 12_288
const MAX_PENDING_POSTS = 512
const ACK_DEADLINE_MS = 10_000

export class WebviewPostQueue {
  private readonly pending = new Set<Post>()
  private readonly barriers = new Map<string, Barrier[]>()
  private flushTimer: ReturnType<typeof setImmediate> | null = null
  private sequence = 0
  private readonly lifetime = randomUUID()
  private bytes = 0

  constructor(private readonly broadcast: Broadcast) {}

  enqueue(id: string, msg: unknown, owner = id, document: string = this.lifetime): Promise<boolean> {
    let bytes: number
    try { bytes = Buffer.byteLength(JSON.stringify(msg), "utf8") }
    catch { return Promise.resolve(false) }
    let ownerBytes = 0
    for (const post of this.pending) if (post.owner === owner) ownerBytes += post.bytes
    if (bytes > MAX_MESSAGE_BYTES || this.bytes + bytes > MAX_PENDING_BYTES ||
        ownerBytes + bytes > MAX_OWNER_BYTES || this.pending.size >= MAX_PENDING_POSTS) {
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

  acknowledge(id: string, target: PostTarget, accepted: boolean): void {
    for (const post of this.pending) {
      if (post.sent && post.id === id && post.owner === target.owner && post.document === target.document &&
          post.sequence === target.sequence) this.finish(post, accepted)
    }
    this.release(target.owner)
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
    if (this.flushTimer || ![...this.pending].some(post => this.eligible(post))) return
    this.flushTimer = setImmediate(() => {
      this.flushTimer = null
      this.sendOneFrame()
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
    try { if (this.broadcast("kamin:webview:post", { batch: groups }) === false) throw new Error("no shell recipient") }
    catch (error) {
      for (const post of batch) this.finish(post, false)
      for (const owner of new Set(batch.map(post => post.owner))) this.release(owner)
      transportLog.error("[webview] post broadcast failed", error)
    }
  }

  /** Extension controls wait for preceding posts of this recipient only.
   * A deadline releases uncertain posts; neither a neighbor nor the host waits. */
  broadcastAfterPosts(channel: string, payload: unknown): void {
    const address = payload as { id?: string; owner?: string } | null
    const owner = address?.owner ?? address?.id
    if (!owner) { this.broadcast(channel, payload); return }
    const barriers = this.barriers.get(owner) ?? []
    barriers.push({ after: this.sequence, run: () => { this.broadcast(channel, payload) } })
    this.barriers.set(owner, barriers)
    this.release(owner)
    // Preserve immediate handoff of posts queued before a control.
    while ([...this.pending].some(post => this.eligible(post))) this.sendOneFrame()
  }

  private release(owner: string): void {
    const barriers = this.barriers.get(owner)
    while (barriers?.length) {
      const barrier = barriers[0]
      if (!barrier) break
      if ([...this.pending].some(post => post.owner === owner && post.sequence <= barrier.after)) break
      barriers.shift()
      try { barrier.run() }
      catch (error) { transportLog.error("[webview] control broadcast failed", error) }
    }
    if (!barriers?.length) this.barriers.delete(owner)
    this.schedule()
  }

  /** User close cancels immediately, including posts already in flight. */
  purge(owner: string): void {
    for (const post of this.pending) if (post.owner === owner) this.finish(post, false)
    this.barriers.delete(owner)
  }
}
