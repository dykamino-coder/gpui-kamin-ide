// One ChatGPT chat between its thread and its client: what the thread reports
// goes to the transcript, the live view and the status; what the person sends
// goes to the thread.
import type { ChatPermissionPolicy } from '@kamin/bridge-contracts/permission-policy'
import type { CodexRuntime } from '../codex/codex-runtime'
import type { CodexAgentSession } from '../codex/codex-session'
import { SESSION_CONTEXT_OPEN } from '../codex/normalize'
import type { TurnContext } from '../codex/turn-sender'
import { CodexConsoleRenderer } from '../codex/console-render'
import type { CodexNavigation } from '../codex/navigation'
import type { SwitchMarkerEntry } from '../conversation/switch-record'
import { pendingStart, runObservedLifecycle } from '../hooks/bridge-lifecycle'
import { lifecycleLog } from '../logging/lifecycle'
import type { SessionAgentInput } from '../types/session-agent-input'
import type { PtySession } from '../types/pty'
import type { PrepareSubmission } from './cli-submission-state'
import type { CodexHeldSubmissions } from './codex-held-submissions'
import { CodexInput } from './codex-input'
import { CodexLiveStream } from './codex-live-stream'
import { interruptCodexInput } from './codex-local-status'
import { CodexPlanOffer } from './codex-plan-offer'
import { nextTurnContext } from './codex-session-context'
import { CodexThread, type CodexThreadHooks } from './codex-thread'
import { CodexThreadEvents } from './codex-thread-events'
import { CodexTranscripts } from './codex-transcripts'
import { CodexTurnWatch } from './codex-turn-watch'
import { endCompaction } from './compaction-progress'
import type { ConversationRef } from '../conversation/conversation-ref'
import { leaveSharedConversation } from './leave-conversation'
import { CodexUsageRow } from './codex-usage-row'
import { declareConversationIdentity } from './session-conversation-identity'
import { sendToClient } from './session-io'
import { sessionWasUsed } from './session-use'

export interface CodexBindingHooks extends CodexThreadHooks {
  /** Bridge Console text (the virtual PTY's output). */
  console?(data: string): void
  /** Silence of a running turn that is a stall (CodexTurnWatch). */
  stallMs?: number
  /** The chat's session instructions without the model line (developerInstructions). */
  instructions?: string
}

export class CodexSessionBinding implements SessionAgentInput {
  disposed = false
  readonly thread: CodexThread
  readonly turns: CodexTurnWatch
  readonly transcripts: CodexTranscripts
  readonly messages: CodexInput
  readonly plan: CodexPlanOffer
  readonly stream: CodexLiveStream
  readonly usage: CodexUsageRow
  private readonly events = new CodexThreadEvents(this)
  private readonly console = new CodexConsoleRenderer()

  constructor(
    readonly session: PtySession,
    agent: CodexAgentSession,
    readonly runtime: CodexRuntime,
    transcriptPath: string,
    cwd?: string,
    private readonly hooks?: CodexBindingHooks,
  ) {
    const say = (text: string, level: 'warning' | 'error') => this.appendSystem(text, level)
    this.turns = new CodexTurnWatch(session.id, say, hooks?.stallMs)
    this.stream = new CodexLiveStream(session)
    this.usage = new CodexUsageRow(session, runtime, () => this.disposed)
    this.plan = new CodexPlanOffer(session, () => this.agent, { say, submit: (text) => this.submit(text) })
    this.thread = new CodexThread(session.id, agent, hooks, {
      follow: (next) => this.events.follow(next),
      turnRuns: () => this.turnRuns,
      cutOff: () => {
        this.turns.reset()
        this.stream.flush()
        this.activity(false)
      },
      resumed: () => this.queue.next(),
      say,
    })
    this.transcripts = new CodexTranscripts(session, transcriptPath, cwd || undefined, {
      agent: () => this.agent,
      busy: () => this.messages.busy,
      observe: (event, written) => {
        this.queue.steers.observe(event, written)
        if (event.kind === 'turn.completed') this.queue.steers.ended()
      },
    })
    this.messages = new CodexInput(this)
    this.thread.listen()
    // Only a thread with history can have spawned subagents before.
    if (this.transcripts.journal.resumedAt) this.transcripts.restoreSubagents(agent)
  }

  /** The thread's live agent (replaced after an app-server restart). */
  get agent(): CodexAgentSession {
    return this.thread.agent
  }

  get turnRuns(): boolean {
    return this.turns.open || this.agent.running
  }

  get transcriptPath(): string {
    return this.transcripts.file
  }

  /** /rewind of the current thread. */
  get navigation(): CodexNavigation {
    return this.transcripts.navigation
  }

  get queue(): CodexHeldSubmissions {
    return this.messages.held
  }

  setWorkspacePermission(mode: ChatPermissionPolicy): void {
    this.agent.setWorkspacePermission(mode)
  }

  /** A model change: the next turn's entries carry the new model. */
  modelChanged(model: string): void {
    this.transcripts.journal.setModel(model)
  }

  dispose(): void {
    this.disposed = true
    endCompaction(this.session)
    this.queue.close()
    this.plan.dispose()
    this.stream.dispose()
    this.turns.dispose()
    this.thread.dispose()
    this.transcripts.dispose()
  }

  /** Ends the thread for good (session teardown). */
  async stop(reason: string): Promise<void> {
    await this.thread.stop(reason)
    await this.transcripts.close()
  }

  // ── Another thread in this chat (/clear, /resume) ──────────────────────
  // As the Claude CLI's /clear and /resume do in a running session: the chat
  // stays open, the thread left can be resumed, the view follows the new transcript.

  refuseWhileBusy(): void {
    if (this.turnRuns) throw new Error('Wait for the current reply to finish, or press Stop.')
    if (this.transcripts.journal.behind) throw new Error('The server cannot save this chat now. Try again when it can.')
  }

  async replaceThread(resumeThreadId: string | undefined, branch?: ConversationRef): Promise<void> {
    this.refuseWhileBusy()
    const replaced = await this.thread.replace(resumeThreadId)
    if (!replaced) return
    const { session } = this
    const threadId = replaced.to
    this.stream.flush()
    this.usage.newThread()
    session.model = this.agent.model ?? session.model
    this.transcripts.open(threadId, session.model)
    if (resumeThreadId) this.transcripts.restoreSubagents(this.agent)
    leaveSharedConversation(session, threadId, true, branch)
    declareConversationIdentity(session, threadId, undefined, false)
    if (!session.conversation) session.jsonlWatcher?.followFixedTranscript?.(this.transcriptPath)
    this.toConsole((console) =>
      console.notice('info', resumeThreadId ? `Resumed conversation ${threadId}` : `New conversation ${threadId}`),
    )
    lifecycleLog('codex_thread_replaced', {
      sessionId: session.id,
      previousConversationId: replaced.from ?? undefined,
      conversationId: threadId,
      resumeRequested: Boolean(resumeThreadId),
    })
    void runObservedLifecycle(session, { event: 'SessionStart', source: resumeThreadId ? 'resume' : 'clear' })
    this.pushPlanLimits()
  }

  submit(text: string, submissionId?: string, userText = text, prepare?: PrepareSubmission): void {
    // An answer sent instead of the plan card is the answer to it.
    this.plan.withdraw()
    this.messages.submit(text, submissionId, userText, prepare)
  }

  /** Server-advertised actions on an addressed waiting message. */
  action(id: string, action: string): string | undefined {
    return this.queue.action(id, action)
  }

  showStatus(text: string, submissionId?: string): void {
    this.messages.showStatus(text, submissionId)
  }

  /** What keeps the chat awake (idle hibernation): a turn that runs, a message
   *  on its way to the thread, or a thread being resumed. */
  liveWork(): 'turn' | 'submission' | null {
    return this.messages.liveWork()
  }

  /** Ctrl+C, or Escape typed in the console (as a CLI console stops its turn). */
  input(data: string): boolean {
    return interruptCodexInput(data, this.agent.interrupt.bind(this.agent), () => this.activity(false))
  }

  /** What the thread's next turn must carry of the chat's context. */
  async turnContext(): Promise<TurnContext | null> {
    const start = await pendingStart(this.session)
    const settings = nextTurnContext(this.session, this.agent, this.runtime, this.hooks?.instructions)
    if (!start) return settings
    if (!start.context.length) {
      start.delivered()
      return settings
    }
    return {
      text: [settings?.text, SESSION_CONTEXT_OPEN, ...start.context, '</bridge_session_context>']
        .filter(Boolean)
        .join('\n\n'),
      delivered() {
        start.delivered()
        settings?.delivered()
      },
    }
  }

  /** Restore live progress, including a retry that ended while detached. */
  replay(): void {
    this.activity(this.turnRuns)
    this.events.replayRetry()
    this.pushPlanLimits()
    this.messages.showNavigation()
  }

  pushPlanLimits(): void {
    this.usage.push()
  }

  activity(working: boolean): void {
    sessionWasUsed(this.session)
    sendToClient(this.session.ws, {
      type: 'session:activity',
      sessionId: this.session.id,
      rawTitle: '',
      isWorking: working,
      hookDriven: true,
      promptReady: !working,
      waiting: false,
    })
  }

  toConsole(render: (console: CodexConsoleRenderer) => string): void {
    this.hooks?.console?.(render(this.console))
  }

  appendSystem(text: string, level: 'info' | 'warning' | 'error'): void {
    this.toConsole((console) => console.notice(level, text))
    const threadId = this.agent.conversationId()
    if (!threadId) return
    this.transcripts.journal.add({ kind: 'notice', threadId, at: Date.now(), level, message: text })
  }

  appendSwitchMarker(marker: SwitchMarkerEntry): void {
    this.transcripts.journal.addSwitchMarker(marker)
  }
}
