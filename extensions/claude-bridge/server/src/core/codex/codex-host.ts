// One codex app-server process and its threads: one thread per Bridge session.
//
// Notifications are routed by `params.threadId`. Frames for a thread nobody
// has attached yet are kept (codex-early-history.ts) and replayed on attach.

import type { CodexExit } from './app-server'
import { CodexAppServer, type CodexAppServerOptions } from './app-server'
import { EarlyHistory, replayEarly, type EarlyHistoryLimits } from './codex-early-history'
import type { CodexProcess, RetireReason, ThreadSink } from './codex-host-contracts'
import { HostLifetime } from './codex-host-lifetime'
import { answerServerRequest } from './codex-server-requests'
import type { JsonRpcConnection } from './jsonrpc'
import type { RequestId } from './protocol'

interface CodexHostOptions extends EarlyHistoryLimits {
  /** Close the process this long after its last thread detached. */
  idleCloseMs?: number
}

export class CodexHost {
  private readonly sinks = new Map<string, ThreadSink>()
  private readonly early: EarlyHistory
  private readonly admissions = new Map<string, { token: symbol; historyLost: boolean }>()
  private exit: CodexExit | undefined
  private readonly hostListeners = new Set<(method: string, params: unknown) => void>()
  private readonly lifetime: HostLifetime
  private closed = false
  private exitedUnexpectedly = false
  private readonly closeListeners = new Set<() => void>()
  /** Other live hosts of the same home (a replaced one still serving its threads). */
  private peers: () => Iterable<CodexHost> = () => []

  constructor(
    readonly process: CodexProcess,
    options: CodexHostOptions = {},
  ) {
    this.lifetime = new HostLifetime(options.idleCloseMs, () => this.close())
    this.early = new EarlyHistory(options, (evicted) => {
      const admission = this.admissions.get(evicted)
      if (admission) admission.historyLost = true
    })
    process.rpc.setServerRequestHandler((method, params, id) => this.answerRequest(method, params, id))
    process.rpc.onNotification((method, params, frame) => this.route(method, params, frame.emittedAtMs))
    process.onExit((exit) => {
      // Exit without close(): the app-server died under its threads.
      if (!this.closed) this.exitedUnexpectedly = true
      this.closed = true
      this.exit = exit
      this.lifetime.inUse()
      for (const sink of [...this.sinks.values()]) sink.onExit(exit)
      this.sinks.clear()
      // Pending attachments must still receive their completion and exit.
      for (const listener of this.closeListeners) listener()
    })
  }

  /** An MCP server's question goes to the chat of its thread; the rest follow
   *  the decline policy (answerServerRequest). */
  private answerRequest(method: string, params: unknown, id: RequestId): unknown {
    if (method === 'mcpServer/elicitation/request') {
      const threadId = (params as { threadId?: unknown } | undefined)?.threadId
      const asked = typeof threadId === 'string' ? this.sinks.get(threadId)?.onElicitation?.(params, id) : undefined
      if (asked) return asked
    }
    return answerServerRequest(method)
  }

  static async start(options: CodexAppServerOptions, hostOptions?: CodexHostOptions): Promise<CodexHost> {
    return new CodexHost(await CodexAppServer.start(options), hostOptions)
  }

  get rpc(): JsonRpcConnection {
    return this.process.rpc
  }

  get alive(): boolean {
    return !this.closed && !this.process.exited
  }

  /** Once IDs have been evicted, only retained histories can be trusted.
   * New conversations need a fresh host; attached conversations keep running. */
  get acceptsNewThreads(): boolean {
    return this.early.complete
  }

  get threadCount(): number {
    return this.sinks.size
  }

  /** The process exited without being closed (crash, kill) — not an idle close. */
  get crashed(): boolean {
    return this.exitedUnexpectedly
  }

  /** A delayed spawn receipt must not reopen a closed child or override its declared parent. */
  canAdoptChild(id: string, parent: string): boolean {
    const declared = this.early.of(id)?.parent
    return (!declared || declared === parent) && !this.early.hasLeft(id) && !this.isAttached(id)
  }

  isAttached(threadId: string): boolean {
    return this.owner(threadId) !== undefined
  }

  /** A replaced host can still own a thread of the same home. */
  owner(threadId: string): CodexHost | undefined {
    if (this.sinks.has(threadId) || this.admissions.has(threadId)) return this
    for (const peer of this.peers())
      if (peer !== this && peer.alive && (peer.sinks.has(threadId) || peer.admissions.has(threadId))) return peer
    return undefined
  }

  setPeers(peers: () => Iterable<CodexHost>): void {
    this.peers = peers
  }

  /** Replaced by a new app-server: keep serving the attached threads, close
   *  `graceMs` after none is left. The grace covers a caller that acquired
   *  this host just before the replacement and has not attached yet. */
  retire(graceMs: number, reason: RetireReason = 'account-changed'): void {
    if (!this.alive || this.replaced) return
    this.lifetime.retire(graceMs, reason)
    this.closeWhenUnused()
  }

  /** retire() was called: a newer app-server serves new threads. */
  get replaced(): boolean {
    return this.lifetime.replaced
  }

  /** A replaced app-server that serves no thread any more closes now instead
   *  of after its grace: a thread moving to the new app-server needs codex's
   *  writer lock, which the old process holds while it keeps the thread loaded. */
  async closeIfReplacedAndUnused(): Promise<void> {
    if (!this.replaced || !this.alive || this.sinks.size > 0 || this.admissions.size > 0) return
    await this.close()
  }

  /** Why it was replaced; undefined while it serves new threads. */
  get replacedBecause(): RetireReason | undefined {
    return this.lifetime.replacedBecause
  }

  private closeWhenUnused(): void {
    if (this.sinks.size === 0 && this.admissions.size === 0 && this.alive) this.lifetime.unused()
  }

  /** Account-level notifications (rate limits, login, account) without a thread. */
  onHostNotification(listener: (method: string, params: unknown) => void): () => void {
    this.hostListeners.add(listener)
    return () => this.hostListeners.delete(listener)
  }

  onClose(listener: () => void): () => void {
    this.closeListeners.add(listener)
    return () => this.closeListeners.delete(listener)
  }

  private route(method: string, params: unknown, emittedAtMs: unknown): void {
    if (this.closed) return
    const { threadId, thread } = (params ?? {}) as {
      threadId?: unknown
      thread?: { id?: unknown; parentThreadId?: unknown } | null
    }
    const id = typeof threadId === 'string' ? threadId : method === 'thread/started' ? thread?.id : undefined
    if (typeof id !== 'string') {
      for (const listener of this.hostListeners) listener(method, params)
      return
    }
    const sink = this.sinks.get(id)
    if (sink) {
      sink.onNotification(method, params, emittedAtMs)
      return
    }
    if (this.early.hasLeft(id) && !this.admissions.has(id)) return
    const pending = this.early.keep(id, method, params, emittedAtMs, this.admissions.get(id)?.historyLost)
    const parent = method === 'thread/started' ? thread?.parentThreadId : undefined
    if (typeof parent === 'string') {
      pending.parent ??= parent
      this.sinks.get(parent)?.onChildThread?.(id)
    }
  }

  /** Routes the thread's notifications to `sink`, replaying any that arrived first. */
  attach(threadId: string, sink: ThreadSink): () => void {
    return this.attachOwned(threadId, sink)
  }

  /** Reserve before thread/resume so a retired thread keeps early events. */
  reserveResume(threadId: string): { attach(sink: ThreadSink): () => void; dispose(): void } {
    if (!this.alive) throw new Error('codex host is closed')
    if (this.owner(threadId)) throw new CodexThreadBusyError(threadId)
    if (this.admissions.size >= this.early.maxThreads) throw new Error('too many codex threads awaiting attachment')
    const token = Symbol(threadId)
    this.admissions.set(threadId, { token, historyLost: this.early.isLost(threadId) })
    this.lifetime.inUse()
    return {
      attach: (sink) => this.attachOwned(threadId, sink, token),
      dispose: () => {
        if (this.admissions.get(threadId)?.token !== token) return
        this.admissions.delete(threadId)
        this.early.forget(threadId)
        this.retireThread(threadId)
      },
    }
  }

  private attachOwned(threadId: string, sink: ThreadSink, token?: symbol): () => void {
    const admission = this.admissions.get(threadId)
    if ((admission && admission.token !== token) || (token && !admission)) throw new CodexThreadBusyError(threadId)
    const pending = this.early.of(threadId)
    if (!this.alive && !pending && !admission) throw new Error('codex host is closed')
    if (admission?.historyLost || (this.early.isLost(threadId) && (pending || !this.sinks.has(threadId))))
      throw new Error('codex early history was evicted; reopen the conversation to recover its state')
    // One writer per thread: a second session on a live thread would interleave
    // turns on the same rollout (field lesson: a duplicate broke the thread).
    const owner = this.sinks.get(threadId)
    if (owner && owner !== sink) throw new CodexThreadBusyError(threadId)
    this.lifetime.inUse()
    this.early.returned(threadId)
    this.admissions.delete(threadId)
    if (this.alive) this.sinks.set(threadId, sink)
    this.early.forget(threadId)
    replayEarly(pending, sink)
    if (this.exit) sink.onExit(this.exit)
    return () => this.detach(threadId, sink)
  }

  private detach(threadId: string, sink: ThreadSink): void {
    if (this.sinks.get(threadId) !== sink) return
    this.sinks.delete(threadId)
    this.retireThread(threadId)
  }

  private retireThread(threadId: string): void {
    this.early.leave(threadId)
    this.closeWhenUnused()
  }

  async close(graceMs?: number): Promise<void> {
    this.lifetime.inUse()
    this.closed = true
    await this.process.close(graceMs)
  }
}

export class CodexThreadBusyError extends Error {
  constructor(readonly threadId: string) {
    super('this ChatGPT conversation is already open in another Bridge session')
    this.name = 'CodexThreadBusyError'
  }
}
