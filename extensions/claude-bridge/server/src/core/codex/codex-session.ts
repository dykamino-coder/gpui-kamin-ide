// A session owns one thread in the shared app-server. Resume resends its MCP endpoint.
import type { CodexPrompt } from './prompt-input'
import { randomUUID } from 'node:crypto'
import type { ChatPermissionPolicy } from '@kamin/bridge-contracts/permission-policy'
import { codexWorkspacePermissions } from './workspace-permissions'
import type { AgentCapabilities, AgentSession, SetModelOutcome } from '../engine/agent-session'
import { agentEventStream } from '../engine/event-stream'
import type { CodexExit } from './app-server'
import type { CodexSessionOptions } from './session-options'
export type { CodexSessionOptions } from './session-options'
import type { CodexHost, RetireReason, ThreadSink } from './codex-host'
import type { CollaborationMode } from './collaboration-modes'
import { CodexSubagents, spawnedThreads } from './codex-subagents'
import { CodexElicitations } from './codex-elicitation'
import { JsonRpcError } from './jsonrpc'
import { noActiveTurn, SteerRefused } from './steer-refusal'
import { CodexEventNormalizer } from './normalize'
import { textInput } from './protocol'
import type { RequestId, ThreadStartResponse, TurnStartResponse, TurnSteerResponse, UserInput } from './protocol'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.codex.codex-session')
/** Reasoning summary requested on every turn: what the chat shows as thinking. */
export const CODEX_REASONING_SUMMARY = 'auto' as const
/** Text a new turn carries before the user's message (unseen session context); `delivered`: codex took it. */
export interface TurnContext {
  text: string
  delivered(): void
}
export interface HistoryTurn {
  id: string
  status?: string
  items?: Array<{ type: string; id: string; clientId?: string; content?: Array<{ type: string; text?: string }> }>
}

export interface HistoryPage {
  data: HistoryTurn[]
  nextCursor?: string | null
}

/** Completed turns a session still recognises (CodexAgentSession.completed). */
export const COMPLETED_TURNS_KEPT = 64

export class CodexAgentSession implements AgentSession, ThreadSink {
  readonly engine = 'codex' as const
  readonly capabilities: AgentCapabilities = { nativeSteer: true, liveModelSwitch: true, normalizedTranscript: true }
  readonly events = agentEventStream(() => this.conversationId() ?? this.id)
  private readonly normalizer = new CodexEventNormalizer()
  private threadId: string | null = null
  /** codex saves a thread with its first user message (none before it to list or copy); a resumed one has. */
  private turnsStarted = false
  private historyMode: unknown
  private activeTurnId: string | null = null
  /** The last turns that completed, so a late turn/start response, turn/started or compaction receipt
   *  cannot revive one. One turn runs at a time, so a window (COMPLETED_TURNS_KEPT) is enough. */
  private readonly completed = new Set<string>()
  private nextModel: string | undefined
  private currentModel: string | null = null
  private effort: string | undefined
  private collaborationMode: CollaborationMode | undefined
  private workspacePermission: ChatPermissionPolicy | undefined
  private readonly idleWaiters = new Set<() => void>()
  private compaction?: { turnId?: string; recorded: boolean; finish(error?: Error): void }
  private detach: (() => void) | undefined
  private stopped = false
  /** Submissions go out one at a time: a second message sent while the first
   *  turn/start is in flight must steer that turn, not race a second turn. */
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
    this.effort = options.effort
    this.workspacePermission = options.workspacePermission
    this.collaborationMode =
      options.collaborationMode === 'default' && !options.availableModes?.includes('default')
        ? undefined
        : options.collaborationMode
  }

  static async start(options: CodexSessionOptions): Promise<CodexAgentSession> {
    const session = new CodexAgentSession(options.id ?? randomUUID(), options)
    await session.openThread()
    return session
  }

  private async openThread(): Promise<void> {
    const o = this.options
    const policy = this.workspacePermission && codexWorkspacePermissions(this.workspacePermission)
    const common = {
      model: o.model ?? null,
      cwd: o.cwd,
      approvalPolicy: policy ? policy.approvalPolicy : (o.approvalPolicy ?? 'never'),
      sandbox: policy ? policy.sandbox : (o.sandbox ?? 'read-only'),
      ...(o.threadConfig ? { config: o.threadConfig } : {}),
      ...(o.developerInstructions ? { developerInstructions: o.developerInstructions } : {}),
    }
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
      this.turnsStarted = Boolean(o.resumeThreadId)
      this.historyMode = response.thread.historyMode
      if (admission && this.threadId !== o.resumeThreadId) throw new Error('codex resumed a different thread')
      this.currentModel = response.model ?? response.thread.model ?? null
      // No chosen effort: the thread runs on the one its config resolves (which a
      // user's codex config may set below the model's default). Every turn then
      // names it, so the chat, the model line and the engine agree.
      if (!this.effort && response.reasoningEffort) this.effort = response.reasoningEffort
      this.detach = admission ? admission.attach(this) : o.host.attach(this.threadId, this)
      this.events.emit({
        kind: 'session.started',
        threadId: this.threadId,
        at: Date.now(),
        engine: 'codex',
        model: response.model ?? response.thread.model ?? null,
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
    return this.activeTurnId !== null
  }

  onNotification(method: string, params: unknown, emittedAtMs: unknown): void {
    const turnId = (params as { turn?: { id?: string } } | undefined)?.turn?.id
    if (method === 'turn/started' && turnId && !this.completed.has(turnId)) this.activeTurnId = turnId
    const compact = this.compaction
    if (compact) {
      if (method === 'turn/started' && turnId && !this.completed.has(turnId)) compact.turnId ??= turnId
      const item = params as { turnId?: string; item?: { type?: string } } | undefined
      if (
        method === 'item/completed' &&
        item?.turnId &&
        !this.completed.has(item.turnId) &&
        item.item?.type === 'contextCompaction'
      ) {
        compact.turnId ??= item.turnId
        if (item.turnId === compact.turnId) compact.recorded = true
      }
      if (method === 'turn/completed' && turnId && turnId === compact.turnId) {
        const turn = (params as { turn: { status?: string; error?: { message?: string } } }).turn
        compact.finish(
          turn.status === 'completed' && compact.recorded
            ? undefined
            : new Error(
                `codex compaction failed: ${turn.error?.message ?? (turn.status === 'completed' ? 'missing completion receipt' : turn.status) ?? 'missing completion receipt'}`,
              ),
        )
      }
    }
    if (method === 'serverRequest/resolved') this.elicitations.resolved(params)
    this.claimSubagents(method, params)
    for (const event of this.normalizer.normalize(method, params, emittedAtMs)) {
      if (event.kind === 'context.compacting' || event.kind === 'context.compaction')
        event.trigger = compact?.turnId === event.turnId ? 'manual' : 'auto'
      this.events.emit(event)
    }
    if (method === 'turn/completed' && turnId) {
      this.completed.delete(turnId)
      this.completed.add(turnId)
      if (this.completed.size > COMPLETED_TURNS_KEPT) this.completed.delete(this.completed.values().next().value!)
      if (turnId === this.activeTurnId) {
        this.activeTurnId = null
        this.releaseIdle()
      }
    }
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
    this.compaction?.finish(new Error('codex compaction receipt lost in event gap'))
    this.events.emit({ kind: 'stream.gap', threadId: this.threadId ?? '', at: Date.now(), droppedEvents })
  }

  onExit(exit: CodexExit): void {
    this.compaction?.finish(new Error('codex exited before compaction completed'))
    this.elicitations.close()
    this.activeTurnId = null
    this.releaseIdle()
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

  private releaseIdle(): void {
    for (const waiter of this.idleWaiters) waiter()
    this.idleWaiters.clear()
  }

  private requireThread(): string {
    if (this.stopped || !this.threadId || !this.options.host.alive) throw new Error('codex session is not running')
    return this.threadId
  }

  /** A running turn is steered; otherwise a new turn starts. Calls are
   *  serialized, so quick successive messages become one turn plus steers. */
  send(text: CodexPrompt, submissionId?: string, context?: () => TurnContext | null): Promise<void> {
    const next = this.sending.then(async () => {
      this.requireThread()
      return this.deliver(typeof text === 'string' ? textInput(text) : await text(), submissionId, context)
    })
    this.sending = next.catch(() => undefined)
    return next
  }

  private async deliver(input: UserInput[], submissionId?: string, context?: () => TurnContext | null): Promise<void> {
    if (this.activeTurnId) return this.steerNow(input, submissionId, context)
    const threadId = this.requireThread()
    // Only a new turn carries the context: a steer joins a turn that already has it.
    const extra = context?.() ?? null
    const requestedEffort = this.effort
    const mode = this.collaborationMode
    const model = this.currentModel
    if (mode && (!model || !this.options.availableModes?.includes(mode))) {
      throw new Error('The selected Codex collaboration mode is unavailable for this thread.')
    }
    // Counted from the attempt: a turn codex took before failing still saved it.
    this.turnsStarted = true
    const policy = this.workspacePermission && codexWorkspacePermissions(this.workspacePermission)
    const response = await this.options.host.rpc.request<TurnStartResponse>('turn/start', {
      threadId,
      ...(policy ? { approvalPolicy: policy.approvalPolicy, sandboxPolicy: policy.sandboxPolicy } : {}),
      input: extra ? [...textInput(extra.text), ...input] : input,
      ...(submissionId ? { clientUserMessageId: submissionId } : {}),
      ...(this.nextModel ? { model: this.nextModel } : {}),
      ...(requestedEffort ? { effort: requestedEffort } : {}),
      // The bundled catalog defaults every model to `none`, so without this the
      // app-server never streams a reasoning summary and the chat shows no
      // thinking at all (the CLI only shows it when its config asks).
      summary: CODEX_REASONING_SUMMARY,
      // Null instructions select the app-server's own versioned mode prompt.
      // Use this chat's model and effort; the Plan preset otherwise suggests Medium.
      ...(mode
        ? {
            collaborationMode: {
              mode,
              settings: { model, reasoning_effort: requestedEffort ?? null, developer_instructions: null },
            },
          }
        : {}),
    })
    this.nextModel = undefined
    extra?.delivered()
    const turn = response.turn
    this.events.emit({
      kind: 'turn.requestAccepted',
      threadId,
      turnId: turn.id,
      at: Date.now(),
      requestedEffort: requestedEffort ?? null,
      ...(submissionId ? { clientUserMessageId: submissionId } : {}),
    })
    if (turn.status === 'inProgress' && this.activeTurnId === null && !this.completed.has(turn.id)) {
      this.activeTurnId = turn.id
    }
  }

  async steer(text: string, submissionId?: string): Promise<void> {
    return this.send(text, submissionId)
  }

  /** Run /compact as a separate turn after queued messages and the active turn. */
  compact(onStart?: () => void): Promise<void> {
    const next = this.sending.then(async () => {
      await this.waitForIdle()
      const threadId = this.requireThread()
      let finish!: (error?: Error) => void
      const receipt = new Promise<void>((resolve, reject) => {
        let settled = false
        finish = (error) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          if (this.compaction?.finish === finish) this.compaction = undefined
          if (error) reject(error)
          else resolve()
        }
        // A long chat takes minutes: the turn's own end is waited for, only its start has a limit.
        const timer = setTimeout(
          () => this.compaction?.turnId || finish(new Error('codex did not start the compaction')),
          120_000,
        )
        timer.unref?.()
      })
      // A failed turn can precede the RPC acknowledgement.
      void receipt.catch(() => undefined)
      this.compaction = { recorded: false, finish }
      try {
        onStart?.()
        await Promise.all([this.options.host.rpc.request('thread/compact/start', { threadId }), receipt])
      } finally {
        finish(new Error('codex compaction did not complete'))
      }
    })
    this.sending = next.catch(() => undefined)
    return next
  }

  private async steerNow(input: UserInput[], submissionId?: string, context?: () => TurnContext | null): Promise<void> {
    const turnId = this.activeTurnId
    if (!turnId) return this.deliver(input, submissionId, context)
    const threadId = this.requireThread()
    try {
      const response = await this.options.host.rpc.request<TurnSteerResponse>('turn/steer', {
        threadId,
        input,
        expectedTurnId: turnId,
        ...(submissionId ? { clientUserMessageId: submissionId } : {}),
      })
      this.events.emit({
        kind: 'turn.requestAccepted',
        threadId,
        turnId: response.turnId,
        at: Date.now(),
        requestedEffort: this.effort ?? null,
        ...(submissionId ? { clientUserMessageId: submissionId } : {}),
      })
    } catch (error) {
      // The turn ended between our check and codex's (codex knows none): the text starts a new one.
      if (error instanceof JsonRpcError && (this.activeTurnId !== turnId || noActiveTurn(error))) {
        if (this.activeTurnId === turnId) this.activeTurnId = null
        return this.deliver(input, submissionId, context)
      }
      // Any other answer is codex's no (a review or compaction turn): not delivered.
      throw error instanceof JsonRpcError ? new SteerRefused(error.message) : error
    }
  }

  /** Whether the thread has had a turn (or was resumed with its history). */
  get hasTurns(): boolean {
    return this.turnsStarted
  }

  /** Bounded, newest-first history. No transcript-sized thread/read response.
   *  A thread without a turn has none (codex refuses to list it). */
  history(cursor?: string): Promise<HistoryPage> {
    if (!this.turnsStarted) return Promise.resolve({ data: [], nextCursor: null })
    return this.options.host.rpc.request('thread/turns/list', {
      threadId: this.requireThread(),
      limit: 20,
      sortDirection: 'desc',
      itemsView: 'summary',
      ...(cursor ? { cursor } : {}),
    })
  }

  async historyTurn(turnId: string): Promise<HistoryTurn> {
    const result = await this.options.host.rpc.request<{
      data: Array<{ item: NonNullable<HistoryTurn['items']>[number] }>
    }>('thread/items/list', {
      threadId: this.requireThread(),
      turnId,
      sortDirection: 'asc',
      limit: 1,
    })
    return { id: turnId, items: result.data.map((row) => row.item) }
  }

  /** Serialized with sends; callers must retain an intent before invoking it.
   * A transport error is ambiguous and must never be reported as a refusal. */
  revert(beforeTurnId: string): Promise<void> {
    const next = this.sending.then(async () => {
      if (this.activeTurnId) throw new Error('Wait for the current turn before returning to a prompt.')
      const threadId = this.requireThread()
      const response = await this.options.host.rpc.request<{ thread: { id: string } }>('thread/revert', {
        threadId,
        beforeTurnId,
      })
      if (response.thread.id !== threadId) throw new Error('Revert returned a different conversation.')
    })
    this.sending = next.catch(() => undefined)
    return next
  }

  /** Stop: the running turn and every running subagent it started. A reason when no turn could be asked to end. */
  async interrupt(): Promise<string | undefined> {
    const turnId = this.activeTurnId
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

  /** turn/start.model applies to that turn and all later ones; codex inserts the switch itself. */
  async setModel(model: string): Promise<SetModelOutcome> {
    if (!model) throw new Error('model required')
    this.nextModel = model
    this.currentModel = model
    return 'next-turn'
  }

  get collaboration() {
    return { selected: this.collaborationMode ?? 'default', available: this.options.availableModes ?? [] }
  }

  chooseCollaboration(mode: CollaborationMode): boolean {
    if (mode === 'default' && !this.options.availableModes?.includes(mode)) {
      this.collaborationMode = undefined
      return true
    }
    if (!this.currentModel || !this.options.availableModes?.includes(mode)) return false
    this.collaborationMode = mode
    return true
  }

  /** Apply the host's current policy to the next and later turns. */
  setWorkspacePermission(mode: ChatPermissionPolicy): void {
    this.workspacePermission = mode
  }

  /** Reasoning effort for the next and later turns (turn/start.effort). */
  setEffort(effort: string | undefined): void {
    this.effort = effort
  }

  /** The effort the next turn runs with (sent as turn/start.effort). */
  get reasoningEffort(): string | undefined {
    return this.effort
  }

  /** Model of the thread, or the one requested for the next turn. */
  get model(): string | null {
    return this.currentModel
  }

  /** Resolves once no turn is running (immediately when idle); without 	imeoutMs as long as it takes. */
  waitForIdle(timeoutMs?: number): Promise<void> {
    if (!this.activeTurnId) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer)
        resolve()
      }
      const late = () => {
        this.idleWaiters.delete(done)
        reject(new Error(`codex turn still running after ${timeoutMs}ms`))
      }
      const timer = timeoutMs === undefined ? undefined : setTimeout(late, timeoutMs)
      this.idleWaiters.add(done)
    })
  }

  /** Interrupts a running turn, unsubscribes the thread and ends the event stream. */
  async stop(reason = 'stopped'): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    this.compaction?.finish(new Error('codex compaction cancelled: session stopped'))
    this.elicitations.close()
    const host = this.options.host
    const threadId = this.threadId
    // Subagents end with the session, before its own thread is let go.
    await this.subagents.close()
    if (threadId && host.alive) {
      if (this.activeTurnId) {
        await host.rpc.request('turn/interrupt', { threadId, turnId: this.activeTurnId }).catch(() => undefined)
      }
      await host.rpc.request('thread/unsubscribe', { threadId }, { timeoutMs: 5_000 }).catch(() => undefined)
    }
    this.detach?.()
    this.detach = undefined
    this.activeTurnId = null
    this.releaseIdle()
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
