// A ChatGPT subagent is a codex thread that the session's thread spawned
// (multi-agent; refs codex app-server-protocol v2 Thread.parentThreadId,
// ThreadItem collabAgentToolCall). Its lifecycle belongs to the session, as a
// Claude subagent belongs to its CLI: the session claims it, hears it,
// interrupts it with its own Stop and lets it go when the session ends.
// Without an owner its frames sat in the host's early buffer and were lost.
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import type { CodexHost } from './codex-host'
import type { ThreadSink } from './codex-host-contracts'
import { CodexEventNormalizer } from './normalize'
import { warnLog } from '../logging'

/** `role`: the agent role (codex agent_type) the subagent was spawned with. */
export type SubagentListener = (agentId: string, event: AgentEvent, role?: string | null) => void

/** Live subagents one session holds; the model's own limits are lower. */
export const MAX_SUBAGENTS = 64

export type ChildIdleListener = (info: {
  agentId: string
  agentType: string
  teammateName: string
  teamName: string
}) => void

/** The threads a spawn names, with the model each runs: a v1 spawn call
 *  (collabAgentToolCall) or a v2 start notice (subAgentActivity). codex 0.177
 *  sends no thread/started for a subagent, so these are how any thread, the
 *  session's or a subagent's, learns its children. */
export function spawnedThreads(method: string, params: unknown): Array<{ id: string; model?: string }> {
  if (method !== 'item/started' && method !== 'item/completed') return []
  const item = (params as { item?: Record<string, unknown> } | undefined)?.item
  const model = typeof item?.model === 'string' && item.model ? item.model : undefined
  if (item?.type === 'collabAgentToolCall' && item.tool === 'spawnAgent' && item.status === 'completed')
    return (Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : [])
      .filter((id): id is string => typeof id === 'string')
      .map((id) => ({ id, model }))
  if (item?.type === 'subAgentActivity' && typeof item.agentThreadId === 'string' && item.kind === 'started')
    return [{ id: item.agentThreadId, model }]
  return []
}

interface Child {
  readonly parent: string
  nickname?: string
  active?: boolean
  readonly normalizer: CodexEventNormalizer
  activeTurnId: string | null
  role?: string | null
  /** The model its journal names, announced once. */
  model?: string
  detach?: () => void
}

export class CodexSubagents {
  private readonly children = new Map<string, Child>()
  private readonly listeners = new Set<SubagentListener>()
  private readonly idleListeners = new Set<ChildIdleListener>()
  private closed = false

  constructor(private readonly host: CodexHost) {}

  subscribe(listener: SubagentListener, onIdle?: ChildIdleListener): () => void {
    this.listeners.add(listener)
    if (onIdle) this.idleListeners.add(onIdle)
    return () => {
      this.listeners.delete(listener)
      if (onIdle) this.idleListeners.delete(onIdle)
    }
  }

  /** The subagents this session holds now. */
  get ids(): string[] {
    return [...this.children.keys()]
  }

  /** The thread that spawned a subagent this session holds. */
  parentOf(agentId: string): string | undefined {
    return this.children.get(agentId)?.parent
  }

  /** Claims a thread the session's thread spawned: from the child's own start
   *  or from the parent's spawn call naming it, whichever comes first. A thread
   *  another Bridge session owns stays with it. */
  adopt(threadId: string, parent: string | null, model?: string): void {
    if (typeof threadId !== 'string' || !threadId || this.closed) return
    const known = this.children.get(threadId)
    // Claimed first by its own start, which may name no model: the spawn item does.
    if (known) return this.announce(threadId, known, model)
    if (!parent || !this.host.canAdoptChild(threadId, parent)) return
    if (this.children.size >= MAX_SUBAGENTS) {
      warnLog('Codex subagent not followed: session holds the maximum', { threadId, max: MAX_SUBAGENTS })
      return
    }
    const child: Child = { normalizer: new CodexEventNormalizer(), activeTurnId: null, parent }
    this.children.set(threadId, child)
    this.announce(threadId, child, model)
    const sink: ThreadSink = {
      onNotification: (method, params, at) => {
        if (this.children.get(threadId) === child) this.onChild(threadId, child, method, params, at)
      },
      onGap: (droppedEvents) => {
        child.active = false
        this.emit(threadId, { kind: 'stream.gap', threadId, at: Date.now(), droppedEvents })
      },
      onExit: (exit) => this.release(threadId, child, 'codex app-server exited', exit.code, exit.signal),
      // A subagent's own subagents belong to the same session.
      onChildThread: (id) => this.adopt(id, threadId),
    }
    try {
      // attach replays buffered events synchronously, including thread/closed.
      const detach = this.host.attach(threadId, sink)
      if (this.children.get(threadId) === child) child.detach = detach
      else detach()
    } catch (error) {
      this.children.delete(threadId)
      warnLog('Codex subagent could not be followed', { threadId, error: String(error) })
    }
  }

  /** First, so the child's journal names the model it runs, as a Claude child's
   *  does: from the spawn item or the child's own start, whichever names it first. */
  private announce(threadId: string, child: Child, model: string | undefined): void {
    if (!model || child.model || this.children.get(threadId) !== child) return
    child.model = model
    this.emit(
      threadId,
      { kind: 'session.started', threadId, at: Date.now(), engine: 'codex', model, resumed: false },
      child.role,
    )
  }

  private onChild(threadId: string, child: Child, method: string, params: unknown, at: unknown): void {
    const turnId = (params as { turn?: { id?: string } } | undefined)?.turn?.id
    if (method === 'turn/started' && turnId) child.activeTurnId = turnId
    if (method === 'thread/started') {
      const thread = (params as { thread?: { agentRole?: unknown; agentNickname?: unknown } } | undefined)?.thread
      if (typeof thread?.agentRole === 'string' && thread.agentRole) child.role = thread.agentRole
      if (typeof thread?.agentNickname === 'string' && thread.agentNickname) child.nickname = thread.agentNickname
      const model = (thread as { model?: unknown } | undefined)?.model
      if (typeof model === 'string' && model) this.announce(threadId, child, model)
    }
    // A subagent's own subagents belong to the same session, at any depth.
    for (const spawned of spawnedThreads(method, params)) this.adopt(spawned.id, threadId, spawned.model)
    // Status belongs to the live thread, not the transcript. An initial idle
    // snapshot, a repeated idle or a turn completion alone is not a transition.
    if (method === 'thread/status/changed') {
      const status = (params as { status?: { type?: unknown } } | undefined)?.status?.type
      const becameIdle = child.active && status === 'idle'
      child.active = status === 'active'
      if (becameIdle && !this.closed) {
        for (const report of this.idleListeners)
          report({
            agentId: threadId,
            agentType: child.role || 'default',
            teammateName: child.nickname || threadId,
            teamName: child.parent,
          })
      }
      return
    }
    for (const event of child.normalizer.normalize(method, params, at)) this.emit(threadId, event, child.role)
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
          ? this.host.rpc
              .request('turn/interrupt', { threadId, turnId: child.activeTurnId })
              .catch((error) => warnLog('Interrupting a ChatGPT subagent failed', { threadId, err: String(error) }))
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
    this.emit(
      threadId,
      { kind: 'session.exited', threadId, at: Date.now(), code, signal, reason } as AgentEvent,
      child.role,
    )
  }

  private emit(agentId: string, event: AgentEvent, role?: string | null): void {
    for (const listener of this.listeners) listener(agentId, event, role)
  }
}
