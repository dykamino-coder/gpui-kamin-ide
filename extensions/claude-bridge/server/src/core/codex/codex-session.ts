// A session owns one thread in the shared app-server. Resume resends its MCP endpoint.
import { randomUUID } from 'node:crypto'
import type { ChatPermissionPolicy } from '@kamin/bridge-contracts/permission-policy'
import type { AgentCapabilities, AgentSession, SetModelOutcome } from '../engine/agent-session'
import { agentEventStream } from '../engine/event-stream'
import { ActiveTurn } from './active-turn'
import type { CodexExit } from './app-server'
import { CodexElicitations } from './codex-elicitation'
import type { CodexHost } from './codex-host'
import type { RetireReason, ThreadSink } from './codex-host-contracts'
import { CodexSubagents, spawnedThreads } from './codex-subagents'
import type { CollaborationMode } from './collaboration-modes'
import { CodexEventNormalizer } from './normalize'
import type { CodexPrompt } from './prompt-input'
import { textInput } from './protocol'
import type { RequestId, ThreadStartResponse } from './protocol'
import type { CodexSessionOptions } from './session-options'
import { ThreadCompaction } from './thread-compaction'
import { revertThread, threadTurn, threadTurns, type HistoryPage, type HistoryTurn } from './thread-history'
import { TurnSender, type TurnContext } from './turn-sender'
import { TurnSettings } from './turn-settings'

export class CodexAgentSession implements AgentSession, ThreadSink {
  readonly engine = 'codex' as const
  readonly capabilities: AgentCapabilities = { nativeSteer: true, liveModelSwitch: true, normalizedTranscript: true }
  readonly events = agentEventStream(() => this.conversationId() ?? this.id)
  private readonly normalizer = new CodexEventNormalizer()
  private threadId: string | null = null
  private historyMode: unknown
  private readonly turn = new ActiveTurn()
  private readonly settings: TurnSettings
  private readonly sender: TurnSender
  private readonly compaction = new ThreadCompaction()
  private detach: (() => void) | undefined
  private stopped = false
  private sending: Promise<void> = Promise.resolve()

  /** The subagents this thread spawned; they live and stop with the session. */
  readonly subagents: CodexSubagents
  /** MCP servers' questions this thread has open on the chat's card. */
  private readonly elicitations: CodexElicitations

  private constructor(
    readonly id: string,
    private readonly options: CodexSessionOptions,
  ) {
    this.subagents = new CodexSubagents(options.host)
    this.elicitations = new CodexElicitations(options.elicit)
    this.settings = new TurnSettings(options)
    this.sender = new TurnSender(options.host, this.turn, this.settings, this.events, () => this.requireThread())
  }

  static async start(options: CodexSessionOptions): Promise<CodexAgentSession> {
    const session = new CodexAgentSession(options.id ?? randomUUID(), options)
    await session.openThread()
    return session
  }

  private async openThread(): Promise<void> {
    const o = this.options
    const common = this.settings.forThread()
    const admission = o.resumeThreadId ? o.host.reserveResume(o.resumeThreadId) : undefined
    try {
      const response = o.resumeThreadId
        ? await o.host.rpc.request<ThreadStartResponse>('thread/resume', {
            threadId: o.resumeThreadId,
            ...common,
            excludeTurns: true,
          })
        : await o.host.rpc.request<ThreadStartResponse>('thread/start', { ...common, historyMode: 'paginated' })
      this.threadId = response.thread.id
      this.sender.begun = Boolean(o.resumeThreadId)
      this.historyMode = response.thread.historyMode
      if (admission && this.threadId !== o.resumeThreadId) throw new Error('codex resumed a different thread')
      this.settings.opened(response)
      this.detach = admission ? admission.attach(this) : o.host.attach(this.threadId, this)
      this.events.emit({
        kind: 'session.started',
        threadId: this.threadId,
        at: Date.now(),
        engine: 'codex',
        model: this.settings.model,
        resumed: Boolean(o.resumeThreadId),
      })
      if (typeof response.thread.name === 'string' && response.thread.name.trim()) {
        this.events.emit({
          kind: 'session.title',
          threadId: this.threadId,
          at: Date.now(),
          title: response.thread.name.trim(),
          source: 'ai',
        })
      }
    } finally {
      admission?.dispose()
    }
  }

  conversationId(): string | null {
    return this.threadId
  }

  get navigationAvailable(): boolean {
    return this.historyMode === 'paginated'
  }

  /** The app-server this thread runs on was replaced (a sign-in change). */
  get hostRetired(): RetireReason | undefined {
    return this.options.host.replacedBecause
  }

  /** The app-server this thread runs on. */
  get host(): CodexHost {
    return this.options.host
  }

  get running(): boolean {
    return this.turn.id !== null
  }

  onNotification(method: string, params: unknown, emittedAtMs: unknown): void {
    const turnId = (params as { turn?: { id?: string } } | undefined)?.turn?.id
    if (method === 'turn/started' && turnId) this.turn.started(turnId)
    const askedCompaction = this.compaction.observe(method, params, (id) => this.turn.isOver(id))
    if (method === 'serverRequest/resolved') this.elicitations.resolved(params)
    this.claimSubagents(method, params)
    for (const event of this.normalizer.normalize(method, params, emittedAtMs)) {
      if (event.kind === 'context.compacting' || event.kind === 'context.compaction')
        event.trigger = askedCompaction && askedCompaction === event.turnId ? 'manual' : 'auto'
      this.events.emit(event)
    }
    if (method === 'turn/completed' && turnId) this.turn.ended(turnId)
  }

  /** An MCP server asks the person: the chat's card answers (codex-elicitation.ts). */
  onElicitation(params: unknown, requestId: RequestId): Promise<unknown> | undefined {
    return this.stopped ? undefined : this.elicitations.answer(params, requestId)
  }

  /** A subagent thread of this one started (host routing by parentThreadId). */
  onChildThread(threadId: string): void {
    if (!this.stopped) this.subagents.adopt(threadId, this.threadId)
  }

  /** The parent's spawn call or a subagent's activity names the child threads. */
  private claimSubagents(method: string, params: unknown): void {
    if (this.stopped) return
    for (const child of spawnedThreads(method, params)) this.subagents.adopt(child.id, this.threadId, child.model)
  }

  onGap(droppedEvents: number): void {
    this.compaction.finish(new Error('codex compaction receipt lost in event gap'))
    this.events.emit({ kind: 'stream.gap', threadId: this.threadId ?? '', at: Date.now(), droppedEvents })
  }

  onExit(exit: CodexExit): void {
    this.compaction.finish(new Error('codex exited before compaction completed'))
    this.elicitations.close()
    this.turn.clear()
    this.detach = undefined
    this.events.close({
      kind: 'session.exited',
      threadId: this.threadId ?? '',
      at: Date.now(),
      code: exit.code,
      signal: exit.signal,
      ...(this.stopped ? { reason: 'stopped' } : { reason: 'codex app-server exited' }),
    })
  }

  private requireThread(): string {
    if (this.stopped || !this.threadId || !this.options.host.alive) throw new Error('codex session is not running')
    return this.threadId
  }

  /** Submissions go out one at a time: a second message sent while the first
   *  turn/start is in flight must steer that turn, not race a second turn. */
  private queued(work: () => Promise<void>): Promise<void> {
    const next = this.sending.then(work)
    this.sending = next.catch(() => undefined)
    return next
  }

  /** A running turn is steered; otherwise a new turn starts. */
  send(text: CodexPrompt, submissionId?: string, context?: () => TurnContext | null): Promise<void> {
    return this.queued(async () => {
      this.requireThread()
      return this.sender.deliver(typeof text === 'string' ? textInput(text) : await text(), submissionId, context)
    })
  }

  async steer(text: string, submissionId?: string): Promise<void> {
    return this.send(text, submissionId)
  }

  /** Run /compact as a separate turn after queued messages and the active turn. */
  compact(onStart?: () => void): Promise<void> {
    return this.queued(async () => {
      await this.waitForIdle()
      const threadId = this.requireThread()
      await this.compaction.run(async () => {
        onStart?.()
        await this.options.host.rpc.request('thread/compact/start', { threadId })
      })
    })
  }

  /** Whether the thread has had a turn (or was resumed with its history). */
  get hasTurns(): boolean {
    return this.sender.begun
  }

  /** A thread without a turn has no history (codex refuses to list it). */
  history(cursor?: string): Promise<HistoryPage> {
    if (!this.sender.begun) return Promise.resolve({ data: [], nextCursor: null })
    return threadTurns(this.options.host.rpc, this.requireThread(), cursor)
  }

  async historyTurn(turnId: string): Promise<HistoryTurn> {
    return threadTurn(this.options.host.rpc, this.requireThread(), turnId)
  }

  /** Serialized with sends; callers must retain an intent before invoking it. */
  revert(beforeTurnId: string): Promise<void> {
    return this.queued(async () => {
      if (this.turn.id) throw new Error('Wait for the current turn before returning to a prompt.')
      await revertThread(this.options.host.rpc, this.requireThread(), beforeTurnId)
    })
  }

  /** Stop: the running turn and every running subagent it started. A reason when no turn could be asked to end. */
  async interrupt(): Promise<string | undefined> {
    const turnId = this.turn.id
    if (this.stopped || !this.threadId || !this.options.host.alive) return 'ChatGPT is not running'
    const children = this.subagents.interrupt()
    if (turnId) await this.options.host.rpc.request('turn/interrupt', { threadId: this.threadId, turnId })
    return children.then(() => (turnId ? undefined : 'ChatGPT has not started the turn yet'))
  }

  /** Best-effort native thread rename; older app-servers without thread/name/set ignore it. */
  async rename(name: string): Promise<void> {
    if (!name || this.stopped || !this.threadId || !this.options.host.alive) return
    await this.options.host.rpc.request('thread/name/set', { threadId: this.threadId, name }).catch(() => undefined)
  }

  /** Takes effect with the next turn. */
  async setModel(model: string): Promise<SetModelOutcome> {
    if (!model) throw new Error('model required')
    this.settings.pickModel(model)
    return 'next-turn'
  }

  get collaboration() {
    return this.settings.collaboration
  }

  chooseCollaboration(mode: CollaborationMode): boolean {
    return this.settings.chooseMode(mode)
  }

  /** Apply the host's current policy to the next and later turns. */
  setWorkspacePermission(mode: ChatPermissionPolicy): void {
    this.settings.permission = mode
  }

  /** Reasoning effort for the next and later turns (turn/start.effort). */
  setEffort(effort: string | undefined): void {
    this.settings.effort = effort
  }

  get reasoningEffort(): string | undefined {
    return this.settings.effort
  }

  /** Model of the thread, or the one requested for the next turn. */
  get model(): string | null {
    return this.settings.model
  }

  /** Resolves once no turn is running; without `timeoutMs` as long as it takes. */
  waitForIdle(timeoutMs?: number): Promise<void> {
    return this.turn.whenIdle(timeoutMs)
  }

  /** Interrupts a running turn, unsubscribes the thread and ends the event stream. */
  async stop(reason = 'stopped'): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    this.compaction.finish(new Error('codex compaction cancelled: session stopped'))
    this.elicitations.close()
    const host = this.options.host
    const threadId = this.threadId
    // Subagents end with the session, before its own thread is let go.
    await this.subagents.close()
    if (threadId && host.alive) {
      const turnId = this.turn.id
      if (turnId) await host.rpc.request('turn/interrupt', { threadId, turnId }).catch(() => undefined)
      await host.rpc.request('thread/unsubscribe', { threadId }, { timeoutMs: 5_000 }).catch(() => undefined)
    }
    this.detach?.()
    this.detach = undefined
    this.turn.clear()
    this.events.close({
      kind: 'session.exited',
      threadId: threadId ?? '',
      at: Date.now(),
      code: null,
      signal: null,
      reason,
    })
  }
}
