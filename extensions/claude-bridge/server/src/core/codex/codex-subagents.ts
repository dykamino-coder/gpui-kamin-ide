// A ChatGPT subagent is a codex thread that the session's thread spawned
// (multi-agent; refs codex app-server-protocol v2 Thread.parentThreadId,
// ThreadItem collabAgentToolCall). Its lifecycle belongs to the session, as a
// Claude subagent belongs to its CLI: the session claims it, hears it,
// interrupts it with its own Stop and lets it go when the session ends.
// Without an owner its frames sat in the host's early buffer and were lost.
import type { AgentEvent } from '../../shared/agent-events'
import type { CodexHost, ThreadSink } from './codex-host'
import { CodexEventNormalizer } from './normalize'
import { warnLog } from '../logging'

export type SubagentListener = (agentId: string, event: AgentEvent) => void

/** Live subagents one session holds; the model's own limits are lower. */
export const MAX_SUBAGENTS = 64

interface Child {
  readonly normalizer: CodexEventNormalizer
  activeTurnId: string | null
  /** Its role (v2 Thread.agentRole: default, explorer, worker or a user's). */
  role?: string
  detach?: () => void
}

export class CodexSubagents {
  private readonly children = new Map<string, Child>()
  private readonly listeners = new Set<SubagentListener>()
  private closed = false

  constructor(private readonly host: CodexHost) {}

  subscribe(listener: SubagentListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** The subagents this session holds now. */
  get ids(): string[] {
    return [...this.children.keys()]
  }

  /** The role its thread started with, once its start was heard. */
  roleOf(threadId: string): string | undefined {
    return this.children.get(threadId)?.role
  }

  /** Claims a thread the session's thread spawned: from the child's own start
   *  or from the parent's spawn call naming it, whichever comes first. A thread
   *  another Bridge session owns stays with it. */
  adopt(threadId: string): void {
    if (this.closed || this.children.has(threadId) || this.host.isAttached(threadId)) return
    if (this.children.size >= MAX_SUBAGENTS) {
      warnLog('Codex subagent not followed: session holds the maximum', { threadId, max: MAX_SUBAGENTS })
      return
    }
    const child: Child = { normalizer: new CodexEventNormalizer(), activeTurnId: null }
    this.children.set(threadId, child)
    const sink: ThreadSink = {
      onNotification: (method, params, at) => this.onChild(threadId, child, method, params, at),
      onGap: (droppedEvents) => this.emit(threadId, { kind: 'stream.gap', threadId, at: Date.now(), droppedEvents }),
      onExit: (exit) => this.release(threadId, child, 'codex app-server exited', exit.code, exit.signal),
      // A subagent's own subagents belong to the same session.
      onChildThread: (id) => this.adopt(id),
    }
    try {
      child.detach = this.host.attach(threadId, sink)
    } catch (error) {
      this.children.delete(threadId)
      warnLog('Codex subagent could not be followed', { threadId, error: String(error) })
    }
  }

  private onChild(threadId: string, child: Child, method: string, params: unknown, at: unknown): void {
    const turnId = (params as { turn?: { id?: string } } | undefined)?.turn?.id
    const role = (params as { thread?: { agentRole?: unknown } } | undefined)?.thread?.agentRole
    if (method === 'thread/started' && typeof role === 'string') child.role = role
    if (method === 'turn/started' && turnId) child.activeTurnId = turnId
    for (const event of child.normalizer.normalize(method, params, at)) this.emit(threadId, event)
    if (method === 'turn/completed' && turnId === child.activeTurnId) child.activeTurnId = null
    // codex closed the subagent (closeAgent, or its parent ended it).
    if (method === 'thread/closed') this.release(threadId, child, 'closed')
  }

  /** Stop of the session's turn reaches the subagents it started. */
  async interrupt(): Promise<void> {
    if (!this.host.alive) return
    await Promise.all(
      [...this.children].map(([threadId, child]) =>
        child.activeTurnId
          ? this.host.rpc.request('turn/interrupt', { threadId, turnId: child.activeTurnId }).catch(() => undefined)
          : undefined,
      ),
    )
  }

  /** The session ended: its subagents stop and are let go. */
  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    await this.interrupt()
    const children = [...this.children]
    if (this.host.alive)
      await Promise.all(
        children.map(([threadId]) =>
          this.host.rpc.request('thread/unsubscribe', { threadId }, { timeoutMs: 5_000 }).catch(() => undefined),
        ),
      )
    for (const [threadId, child] of children) this.release(threadId, child, 'stopped')
  }

  private release(
    threadId: string,
    child: Child,
    reason: string,
    code: number | null = null,
    signal: string | null = null,
  ): void {
    if (this.children.get(threadId) !== child) return
    this.children.delete(threadId)
    child.detach?.()
    child.activeTurnId = null
    this.emit(threadId, { kind: 'session.exited', threadId, at: Date.now(), code, signal, reason } as AgentEvent)
  }

  private emit(agentId: string, event: AgentEvent): void {
    for (const listener of this.listeners) listener(agentId, event)
  }
}
