// What each event of a ChatGPT thread means for its chat: the live view, the
// status, the hooks, and last its row in the transcript.
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import type { StreamingStatus } from '@kamin/bridge-contracts/jsonl-types'
import { turnEndNotice } from '@kamin/bridge-client/chat-view'
import { explainCodexEvent } from '../codex/codex-errors'
import type { CodexAgentSession } from '../codex/codex-session'
import { followActivity } from '../codex/follow-activity'
import { runObservedLifecycle, turnEndHook } from '../hooks/bridge-lifecycle'
import { codexSubagentHooks } from '../hooks/codex-subagent-hooks'
import { providerErrorType, recordApiError } from '../stats/api-errors'
import type { CodexSessionBinding } from './codex-session-binding'
import { beginCompaction, endCompaction } from './compaction-progress'
import { CodexSubmissionRows } from './codex-submission-rows'
import { ImageProgress } from './image-progress'
import { publishSessionTitle, sendToClient } from './session-io'

type Reconnect = Extract<StreamingStatus, { reconnect: unknown }>['reconnect']

// v2 ErrorNotification has willRetry but no numeric fields for the counter.
// Only read numbers for display once the protocol has identified a retry.
function counter(message: string) {
  const pair = /(?:^|\s)(\d{1,4})\/(\d{1,4})(?=\s|$)/.exec(message)
  if (!pair) return {}
  const attempt = Number(pair[1])
  const limit = Number(pair[2])
  return attempt > 0 && attempt <= limit ? { attempt, limit } : {}
}

export class CodexThreadEvents {
  // Pair RPC and item for echo suppression independently of asynchronous journal commits.
  private readonly echoes = new CodexSubmissionRows()
  private readonly images = new ImageProgress()
  private reconnect: Reconnect = null

  constructor(private readonly chat: CodexSessionBinding) {}

  replayRetry(): void {
    const { session } = this.chat
    sendToClient(session.ws, { type: 'streaming:status', sessionId: session.id, reconnect: this.reconnect })
  }

  /** Consume transient notices before projection. A transport switch starts
   *  a new retry sequence, but its cause belongs to the same live turn. */
  private liveRetry(event: AgentEvent): boolean {
    if (event.kind === 'notice') {
      if (event.level === 'error' && event.willRetry) {
        const warning = this.reconnect?.warning
        this.reconnect = { ...counter(event.message), ...(warning ? { warning } : {}) }
        this.replayRetry()
        return true
      }
      if (event.level === 'warning' && !event.setup && !event.activity && !event.imageId) {
        // Preview the same cause as a failed turn without creating a transcript
        // row or offering a manual retry while the provider is still trying.
        const cause = turnEndNotice({ type: 'system', level: 'error', content: event.message })
        if (cause?.details) {
          this.reconnect = { warning: { text: cause.text, details: cause.details } }
          this.replayRetry()
          return true
        }
      }
      if (event.level !== 'error') return false
    }
    if (!this.reconnect) return false
    if ((event.kind === 'message.assistant.delta' || event.kind === 'reasoning.delta') && !event.delta) return false
    switch (event.kind) {
      case 'notice': // final error
      case 'turn.started':
      case 'turn.completed':
      case 'session.exited':
      case 'message.assistant.delta':
      case 'message.assistant':
      case 'reasoning.delta':
      case 'reasoning':
      case 'image.started':
      case 'tool.started':
      case 'tool.completed':
      case 'context.compacting':
      case 'context.compaction':
        this.reconnect = null
        this.replayRetry()
    }
    return false
  }

  /** Hears the thread and the subagents it spawned; returns how to stop. */
  follow(agent: CodexAgentSession): () => void {
    const { chat } = this
    const { session } = chat
    const hooks = codexSubagentHooks(session)
    return followActivity(
      agent,
      (event) => {
        if (!chat.disposed) this.on(event)
      },
      (agentId, event, role) => {
        chat.transcripts.subagents.write(agentId, event, role)
        hooks(agentId, event, role)
      },
      (info) => {
        if (!session.teardown && session.engine === 'codex' && chat.agent === agent)
          void runObservedLifecycle(session, { event: 'TeammateIdle', ...info })
      },
    )
  }
  private on(raw: AgentEvent): void {
    const { chat } = this
    const { session, agent, transcripts } = chat
    if (raw.kind === 'turn.requestAccepted' && raw.clientUserMessageId)
      chat.navigation.store.accepted(raw.clientUserMessageId, raw.turnId)
    this.images.observe(session, raw)
    chat.toConsole((console) => console.render(explainCodexEvent(raw, agent.hostRetired)))
    const partial = chat.stream.finish(raw)
    if (partial) transcripts.journal.add(partial)
    chat.turns.observe(raw)
    if (this.liveRetry(raw)) return
    if (raw.kind === 'session.exited') {
      endCompaction(session)
      transcripts.journal.run(() => chat.queue.steers.ended())
      // Our own stop ends the thread; anything else is the app-server dying.
      if (raw.reason === 'codex app-server exited') chat.thread.recover(raw.code)
      return
    }
    const echo = this.echoes.observe(raw, true)
    const event = explainCodexEvent(chat.messages.uploads.project(raw, echo?.id), agent.hostRetired)
    switch (event.kind) {
      case 'turn.started':
        chat.activity(true)
        chat.queue.refresh()
        break
      case 'turn.completed':
        endCompaction(session)
        chat.plan.turnEnded(event.turnId, event.status)
        chat.activity(false)
        void runObservedLifecycle(session, turnEndHook(event.status, event.error?.message))
        // The thread is free once codex's own session saw the end too.
        setImmediate(() => chat.queue.next())
        // A turn error codex already reported as a notice is counted there.
        if (event.status === 'failed' && event.error && !event.errorReported)
          this.recordError(raw.kind, event.error.message)
        chat.pushPlanLimits()
        break
      case 'notice':
        // A retried error is transient; the final outcome is the turn's.
        if (event.level === 'error' && !event.willRetry) this.recordError(raw.kind, event.message)
        break
      case 'message.assistant.delta':
        chat.stream.delta(event)
        break
      case 'message.assistant':
        chat.stream.end(event.id)
        if (event.plan) chat.plan.propose(event.turnId, event.text)
        break
      case 'model.rerouted':
        session.model = event.to
        break
      case 'session.title':
        publishSessionTitle(session, event.title, event.source)
        break
      // `usage` is not counted here: it is projected into the transcript
      // (`api_usage` entry) and the live counters fold it from there, like a
      // Claude usage line (session-jsonl-stats.ts). Its count of the context
      // window goes to the chat's row as every engine's does.
      case 'usage':
        chat.usage.reported(event)
        break
      case 'tool.started':
        session.mcpCallCount++
        break
      // codex compacting on its own (auto); the chat's /compact ran its
      // PreCompact when it was asked for (codex-chat-commands.ts).
      case 'context.compacting':
        if (event.trigger !== 'manual') {
          beginCompaction(session, chat, 0)
          void runObservedLifecycle(session, { event: 'PreCompact', trigger: 'auto' })
        }
        break
      case 'context.compaction':
        endCompaction(session)
        void runObservedLifecycle(session, { event: 'SessionStart', source: 'compact' })
        void runObservedLifecycle(session, {
          event: 'PostCompact',
          trigger: event.trigger ?? 'auto',
        })
        break
    }
    transcripts.journal.add(event)
  }

  /** The dashboard Errors card counts codex failures beside Claude's. */
  private recordError(kind: string, message: string): void {
    const { agent, session } = this.chat
    void recordApiError({
      sessionId: agent.conversationId(),
      userName: session.userName,
      engine: 'codex',
      errorType: providerErrorType(message),
      raw: `${kind}: ${message}`,
    })
  }
}
