// ============================================================================
// One codex app-server per CODEX_HOME (one per Bridge server), one thread per
// Bridge session.
//
// A single process per home means a single writer of auth.json: codex
// refreshes the ChatGPT token in-process, so two processes sharing one home
// could race on the refresh token. The registry below guarantees one live
// host per home even under concurrent session starts.
//
// Notifications are routed by `params.threadId`. A thread's first
// notifications can be dispatched before the caller has processed the
// thread/start response (both arrive on one ordered stream), so frames for a
// not-yet-attached thread are buffered (bounded) and replayed on attach.
// ============================================================================

import type { CodexExit } from './app-server'
import { CodexAppServer, type CodexAppServerOptions } from './app-server'
import { JsonRpcError, METHOD_NOT_FOUND, type JsonRpcConnection } from './jsonrpc'
import type { RequestId } from './protocol'
import { warnLog } from '../logging'

/** What the host needs from a process; CodexAppServer in production, a fake in tests. */
export interface CodexProcess {
  readonly rpc: JsonRpcConnection
  readonly exited: CodexExit | undefined
  onExit(listener: (exit: CodexExit) => void): () => void
  close(graceMs?: number): Promise<CodexExit>
}

export interface ThreadSink {
  onNotification(method: string, params: unknown, emittedAtMs: unknown): void
  onGap(dropped: number): void
  onExit(exit: CodexExit): void
  /** A thread this one spawned (a subagent) started; the owner may attach it. */
  onChildThread?(threadId: string): void
  /** An MCP server's question to the person (codex-elicitation.ts): codex's
   *  answer, or undefined when this thread cannot ask it (it is declined). */
  onElicitation?(params: unknown, requestId: RequestId): Promise<unknown> | undefined
}

type Frame = { method: string; params: unknown; emittedAtMs: unknown; order: number }
type EarlyThread = {
  frames: Frame[]
  dropped: number
  historyLost: boolean
  nextOrder: number
  started?: Frame
  completion?: Frame
}

const DECLINED = 'Bridge does not let codex run this itself; Bridge tools are the only way to act.'

/**
 * Answers for codex→Bridge requests. Built-in exec/patch are already removed
 * by config; declining their approvals is the second line. An MCP server's
 * question that no chat card can take (CodexHost.answerRequest) and
 * request_user_input are declined, and Bridge
 * registers no dynamic tools (every tool is Bridge MCP, which survives resume).
 */
export function answerServerRequest(method: string): unknown {
  switch (method) {
    case 'item/commandExecution/requestApproval':
    case 'item/fileChange/requestApproval':
      return { decision: 'decline' }
    case 'execCommandApproval':
    case 'applyPatchApproval':
      return { decision: { denied: { rejection: DECLINED } } }
    case 'mcpServer/elicitation/request':
      return { action: 'decline', content: null, _meta: null }
    case 'item/tool/call':
      return {
        success: false,
        contentItems: [{ type: 'inputText', text: 'No dynamic tools are registered by Bridge.' }],
      }
    default:
      throw new JsonRpcError(METHOD_NOT_FOUND, `${method} is not supported by Bridge`)
  }
}

export interface CodexHostOptions {
  /** Close the process this long after its last thread detached. */
  idleCloseMs?: number
  maxBufferedPerThread?: number
  maxBufferedThreads?: number
}

/** Why new threads moved to another host: authentication changed, or bounded
 * history can no longer establish an unknown thread's lifecycle. */
export type RetireReason = 'account-changed' | 'signed-out' | 'buffer-overflow'

export class CodexHost {
  private readonly sinks = new Map<string, ThreadSink>()
  private readonly early = new Map<string, EarlyThread>()
  private readonly admissions = new Map<string, { token: symbol; historyLost: boolean }>()
  // A single conservative tombstone bounds memory even if arbitrarily many
  // unknown threads arrive. Missing history after eviction cannot look idle.
  private earlyEvicted = false
  private exit: CodexExit | undefined
  private readonly retired = new Set<string>()
  private readonly hostListeners = new Set<(method: string, params: unknown) => void>()
  private idleTimer: NodeJS.Timeout | undefined
  private closed = false
  private exitedUnexpectedly = false
  private readonly closeListeners = new Set<() => void>()
  /** Set by retire(): replaced, closes after its last thread detaches. */
  private retireGraceMs: number | undefined
  private retireReason: RetireReason | undefined
  /** Other live hosts of the same home (a replaced one still serving its threads). */
  private peers: () => Iterable<CodexHost> = () => []

  constructor(
    readonly process: CodexProcess,
    private readonly options: CodexHostOptions = {},
  ) {
    process.rpc.setServerRequestHandler((method, params, id) => this.answerRequest(method, params, id))
    process.rpc.onNotification((method, params, frame) => this.route(method, params, frame.emittedAtMs))
    process.onExit((exit) => {
      // Exit without close(): the app-server died under its threads.
      if (!this.closed) this.exitedUnexpectedly = true
      this.closed = true
      this.exit = exit
      clearTimeout(this.idleTimer)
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
    return !this.earlyEvicted
  }

  get threadCount(): number {
    return this.sinks.size
  }

  /** The process exited without being closed (crash, kill) — not an idle close. */
  get crashed(): boolean {
    return this.exitedUnexpectedly
  }

  /** A Bridge session already owns this thread, on this app-server or on a
   *  replaced one of the same home that still serves it (codex would refuse
   *  the second writer as "already has an active writer"). */
  isAttached(threadId: string): boolean {
    return this.owner(threadId) !== undefined
  }

  /** The live app-server that serves this thread for a Bridge session: this
   *  one or a replaced one of the same home. Requests about the thread go to
   *  it — another app-server of the home has not loaded the thread. */
  owner(threadId: string): CodexHost | undefined {
    if (this.sinks.has(threadId) || this.admissions.has(threadId)) return this
    for (const peer of this.peers())
      if (peer !== this && peer.alive && (peer.sinks.has(threadId) || peer.admissions.has(threadId))) return peer
    return undefined
  }

  /** The registry names the other live hosts of this home. */
  setPeers(peers: () => Iterable<CodexHost>): void {
    this.peers = peers
  }

  /** Replaced by a new app-server: keep serving the attached threads, close
   *  `graceMs` after none is left. The grace covers a caller that acquired
   *  this host just before the replacement and has not attached yet. */
  retire(graceMs: number, reason: RetireReason = 'account-changed'): void {
    if (!this.alive || this.retireGraceMs !== undefined) return
    this.retireGraceMs = graceMs
    this.retireReason = reason
    if (this.sinks.size === 0 && this.admissions.size === 0) this.armClose(graceMs)
  }

  /** retire() was called: a newer app-server serves new threads. */
  get replaced(): boolean {
    return this.retireGraceMs !== undefined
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
    return this.retireReason
  }

  private armClose(ms: number): void {
    clearTimeout(this.idleTimer)
    this.idleTimer = setTimeout(() => void this.close(), ms)
    this.idleTimer.unref?.()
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
    const threadId = (params as { threadId?: unknown } | undefined)?.threadId
    const id =
      typeof threadId === 'string' ? threadId : method === 'thread/started' ? (params as any)?.thread?.id : undefined
    if (typeof id !== 'string') {
      for (const listener of this.hostListeners) listener(method, params)
      return
    }
    const sink = this.sinks.get(id)
    if (sink) {
      sink.onNotification(method, params, emittedAtMs)
      return
    }
    if (this.retired.has(id) && !this.admissions.has(id)) return
    let pending = this.early.get(id)
    if (!pending) {
      const historyLost = this.admissions.get(id)?.historyLost ?? this.earlyEvicted
      const maxThreads = Math.max(1, this.options.maxBufferedThreads ?? 32)
      if (this.early.size >= maxThreads) {
        const evicted = this.early.keys().next().value!
        this.early.delete(evicted)
        const admission = this.admissions.get(evicted)
        if (admission) admission.historyLost = true
        this.earlyEvicted = true
        warnLog('Codex early history evicted; attachment without retained history will be refused', {
          threadId: evicted,
        })
      }
      pending = { frames: [], dropped: 0, historyLost, nextOrder: 0 }
      this.early.set(id, pending)
    }
    const frame = { method, params, emittedAtMs, order: pending.nextOrder++ }
    if (pending.frames.length < Math.max(0, this.options.maxBufferedPerThread ?? 1_000)) pending.frames.push(frame)
    else if (method === 'turn/started' || method === 'turn/completed') {
      const boundary = method === 'turn/started' ? 'started' : 'completion'
      if (pending[boundary]) pending.dropped++
      pending[boundary] = frame
    } else pending.dropped++
    // A subagent's thread names its parent (v2 Thread.parentThreadId): the
    // session that owns the parent owns the child, and attaching it replays
    // what was buffered, this start included.
    const parent = method === 'thread/started' ? (params as any)?.thread?.parentThreadId : undefined
    if (typeof parent === 'string') this.sinks.get(parent)?.onChildThread?.(id)
  }

  /** Routes the thread's notifications to `sink`, replaying any that arrived first. */
  attach(threadId: string, sink: ThreadSink): () => void {
    return this.attachOwned(threadId, sink)
  }

  /** Own the notification interval before thread/resume is sent. A retired
   * thread otherwise discards precisely the events needed by its new session. */
  reserveResume(threadId: string): { attach(sink: ThreadSink): () => void; dispose(): void } {
    if (!this.alive) throw new Error('codex host is closed')
    if (this.owner(threadId)) throw new CodexThreadBusyError(threadId)
    if (this.admissions.size >= Math.max(1, this.options.maxBufferedThreads ?? 32))
      throw new Error('too many codex threads awaiting attachment')
    const token = Symbol(threadId)
    this.admissions.set(threadId, {
      token,
      historyLost: this.early.get(threadId)?.historyLost ?? (this.earlyEvicted && !this.retired.has(threadId)),
    })
    clearTimeout(this.idleTimer)
    this.idleTimer = undefined
    return {
      attach: (sink) => this.attachOwned(threadId, sink, token),
      dispose: () => {
        if (this.admissions.get(threadId)?.token !== token) return
        this.admissions.delete(threadId)
        this.early.delete(threadId)
        this.retireThread(threadId)
      },
    }
  }

  private attachOwned(threadId: string, sink: ThreadSink, token?: symbol): () => void {
    const admission = this.admissions.get(threadId)
    if ((admission && admission.token !== token) || (token && !admission)) throw new CodexThreadBusyError(threadId)
    const pending = this.early.get(threadId)
    if (!this.alive && !pending && !admission) throw new Error('codex host is closed')
    if (
      admission?.historyLost ||
      pending?.historyLost ||
      (!pending && this.earlyEvicted && !this.retired.has(threadId) && !this.sinks.has(threadId))
    )
      throw new Error('codex early history was evicted; reopen the conversation to recover its state')
    // One writer per thread: a second session on a live thread would interleave
    // turns on the same rollout (field lesson: a duplicate broke the thread).
    const owner = this.sinks.get(threadId)
    if (owner && owner !== sink) throw new CodexThreadBusyError(threadId)
    clearTimeout(this.idleTimer)
    this.idleTimer = undefined
    this.retired.delete(threadId)
    this.admissions.delete(threadId)
    if (this.alive) this.sinks.set(threadId, sink)
    this.early.delete(threadId)
    for (const f of pending?.frames ?? []) sink.onNotification(f.method, f.params, f.emittedAtMs)
    if (pending?.dropped) sink.onGap(pending.dropped)
    // Retain both boundaries: replaying only completion B after a retained
    // start A would leave A apparently running. Original order also preserves
    // an unfinished C that starts after B completes.
    const boundaries = [pending?.started, pending?.completion].filter((f): f is Frame => !!f)
    for (const f of boundaries.sort((a, b) => a.order - b.order)) {
      sink.onNotification(f.method, f.params, f.emittedAtMs)
    }
    if (this.exit) sink.onExit(this.exit)
    return () => this.detach(threadId, sink)
  }

  private detach(threadId: string, sink: ThreadSink): void {
    if (this.sinks.get(threadId) !== sink) return
    this.sinks.delete(threadId)
    this.retireThread(threadId)
  }

  private retireThread(threadId: string): void {
    this.retired.add(threadId)
    if (this.retired.size > 1_000) {
      this.retired.delete(this.retired.values().next().value!)
      // Once a tombstone is forgotten, an unknown ID may be an old thread.
      // Stop admitting new histories on this host rather than resurrecting it.
      this.earlyEvicted = true
      warnLog('Codex detached-thread history evicted; new threads require a fresh host')
    }
    if (this.sinks.size === 0 && this.admissions.size === 0 && this.alive)
      this.armClose(this.retireGraceMs ?? this.options.idleCloseMs ?? 5 * 60_000)
  }

  async close(graceMs?: number): Promise<void> {
    clearTimeout(this.idleTimer)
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

export class CodexRestartPausedError extends Error {
  constructor(
    readonly crashes: number,
    readonly until: number,
  ) {
    super(
      `the codex app-server crashed ${crashes} times in a row; restarts are paused until ${new Date(until).toISOString().slice(11, 16)} UTC`,
    )
    this.name = 'CodexRestartPausedError'
  }
}

/** When a crashed app-server may be started again. Defaults follow the agent
 *  driver's field data: a crash within 2 min of its start twice in a row is a
 *  crash storm (84 empty restarts in one night), and so is any 5 crashes in
 *  10 min; both pause restarts for 5 min instead of looping. */
export interface RestartPolicy {
  now?: () => number
  stormMs?: number
  stormCrashes?: number
  windowMs?: number
  maxCrashes?: number
  cooldownMs?: number
}

/** How long a replaced app-server without threads waits before it closes. */
export const RETIRE_GRACE_MS = 30_000

/** One host per CODEX_HOME for new threads; concurrent acquirers share the
 *  same start. Dead hosts are restarted on the next acquire, within the
 *  restart policy. A replaced host keeps its threads until they detach. */
export class CodexHostRegistry {
  private readonly hosts = new Map<string, Promise<CodexHost>>()
  /** Replaced hosts still serving their threads, per home. */
  private readonly draining = new Map<string, Set<CodexHost>>()
  private readonly history = new Map<
    string,
    { startedAt: number; crashes: number[]; quick: number; pausedUntil: number }
  >()

  constructor(
    private readonly startHost: (home: string) => Promise<CodexHost>,
    private readonly policy: RestartPolicy = {},
  ) {}

  acquire(home: string): Promise<CodexHost> {
    const existing = this.hosts.get(home)
    if (existing)
      return existing.then((host) => {
        if (!host.alive) return this.restart(home, existing)
        if (host.acceptsNewThreads) return host
        if (this.hosts.get(home) === existing) this.replace(home, RETIRE_GRACE_MS, 'buffer-overflow')
        return this.acquire(home)
      })
    const paused = this.pausedUntil(home)
    if (paused) return Promise.reject(new CodexRestartPausedError(this.history.get(home)!.crashes.length, paused))
    return this.launch(home)
  }

  /** Another process changed the home's sign-in (an interactive Codex CLI):
   *  the app-server keeps the account it loaded (codex 0.170.0 reloads auth
   *  from disk only for the same account id, login/src/auth/manager.rs
   *  `reload_if_account_id_matches`). New threads and account reads get a new
   *  app-server at once; the old one keeps its threads and closes after the
   *  last one detaches (CodexHost.retire). A busy host is never closed here. */
  replace(home: string, graceMs = RETIRE_GRACE_MS, reason: RetireReason = 'account-changed'): void {
    const current = this.hosts.get(home)
    if (!current) return
    this.hosts.delete(home)
    void current
      .then((host) => {
        if (!host.alive) return
        const set = this.draining.get(home) ?? new Set<CodexHost>()
        this.draining.set(home, set)
        set.add(host)
        host.onClose(() => {
          set.delete(host)
          if (set.size === 0 && this.draining.get(home) === set) this.draining.delete(home)
        })
        host.retire(graceMs, reason)
      })
      .catch(() => undefined)
  }

  /** The live hosts of `home`: the current one and any replaced one. */
  private homeHosts(home: string, current: CodexHost): CodexHost[] {
    return [current, ...(this.draining.get(home) ?? [])]
  }

  private pausedUntil(home: string): number | null {
    const h = this.history.get(home)
    const now = (this.policy.now ?? Date.now)()
    return h && h.pausedUntil > now ? h.pausedUntil : null
  }

  private noteCrash(home: string): void {
    const now = (this.policy.now ?? Date.now)()
    const h = this.history.get(home)
    if (!h) return
    const windowMs = this.policy.windowMs ?? 10 * 60_000
    h.crashes = [...h.crashes.filter((at) => now - at < windowMs), now]
    h.quick = now - h.startedAt < (this.policy.stormMs ?? 2 * 60_000) ? h.quick + 1 : 0
    if (h.quick >= (this.policy.stormCrashes ?? 2) || h.crashes.length >= (this.policy.maxCrashes ?? 5)) {
      h.pausedUntil = now + (this.policy.cooldownMs ?? 5 * 60_000)
    }
  }

  private restart(home: string, stale: Promise<CodexHost>): Promise<CodexHost> {
    if (this.hosts.get(home) === stale) this.hosts.delete(home)
    return this.acquire(home)
  }

  private launch(home: string): Promise<CodexHost> {
    const now = (this.policy.now ?? Date.now)()
    const prior = this.history.get(home)
    this.history.set(home, {
      startedAt: now,
      crashes: prior?.crashes ?? [],
      quick: prior?.quick ?? 0,
      pausedUntil: 0,
    })
    const started = this.startHost(home).then((host) => {
      host.setPeers(() => this.homeHosts(home, host))
      host.onClose(() => {
        if (host.crashed) this.noteCrash(home)
        if (this.hosts.get(home) === started) this.hosts.delete(home)
      })
      return host
    })
    this.hosts.set(home, started)
    started.catch(() => {
      if (this.hosts.get(home) === started) this.hosts.delete(home)
    })
    return started
  }

  async closeAll(): Promise<void> {
    const all = [
      ...this.hosts.values(),
      ...[...this.draining.values()].flatMap((set) => [...set].map((h) => Promise.resolve(h))),
    ]
    this.hosts.clear()
    this.draining.clear()
    await Promise.all(all.map((p) => p.then((h) => h.close()).catch(() => undefined)))
  }
}
