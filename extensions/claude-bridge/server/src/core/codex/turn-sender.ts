import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import type { EventStream } from '../engine/event-stream'
import type { ActiveTurn } from './active-turn'
import type { CodexHost } from './codex-host'
import { JsonRpcError } from './jsonrpc'
import { textInput } from './protocol'
import type { TurnStartResponse, TurnSteerResponse, UserInput } from './protocol'
import { noActiveTurn, SteerRefused } from './steer-refusal'
import type { TurnSettings } from './turn-settings'

/** Text a new turn carries before the user's message (unseen session context); `delivered`: codex took it. */
export interface TurnContext {
  text: string
  delivered(): void
}

export type TurnContextSource = () => TurnContext | null | Promise<TurnContext | null>

/** Hands the user's input to codex: into the running turn, or as a new one. */
export class TurnSender {
  /** codex saves a thread with its first user message; before it there is none to list or copy. */
  begun = false

  constructor(
    private readonly host: CodexHost,
    private readonly turn: ActiveTurn,
    private readonly settings: TurnSettings,
    private readonly events: EventStream<AgentEvent>,
    /** Throws when the thread cannot take a request. */
    private readonly requireThread: () => string,
  ) {}

  // Thread submissions are serialized. A native start notification can
  // precede the reply that supplies the turn id to deliver().
  private startingModel?: string | null

  annotate(event: AgentEvent): AgentEvent {
    if (event.kind === 'turn.started' && this.startingModel !== undefined) event.requestedModel = this.startingModel
    return event
  }

  /** A running turn is steered; otherwise a new turn starts. */
  async deliver(input: UserInput[], submissionId?: string, context?: TurnContextSource): Promise<void> {
    if (this.turn.id) return this.steer(input, submissionId, context)
    const threadId = this.requireThread()
    // Only a new turn carries the context: a steer joins a turn that already has it.
    // A ready turn must reach turn/start before the next model choice.
    const prepared = context?.()
    const extra = prepared && 'then' in prepared ? await prepared : prepared
    if (this.requireThread() !== threadId) throw new Error('Thread changed while preparing the turn')
    const { effort, model, params, taken } = this.settings.forTurn()
    // Counted from the attempt: a turn codex took before failing still saved it.
    this.begun = true
    let response: TurnStartResponse
    this.startingModel = model
    try {
      response = await this.host.rpc.request<TurnStartResponse>('turn/start', {
        threadId,
        input: extra ? [...textInput(extra.text), ...input] : input,
        ...(submissionId ? { clientUserMessageId: submissionId } : {}),
        ...params,
      })
    } finally {
      this.startingModel = undefined
    }
    taken()
    extra?.delivered()
    const turn = response.turn
    this.events.emit({
      kind: 'turn.requestAccepted',
      threadId,
      turnId: turn.id,
      at: Date.now(),
      requestedModel: model,
      requestedEffort: effort ?? null,
      ...(submissionId ? { clientUserMessageId: submissionId } : {}),
    })
    this.turn.accepted(turn)
  }

  private async steer(input: UserInput[], submissionId?: string, context?: TurnContextSource): Promise<void> {
    const turnId = this.turn.id
    if (!turnId) return this.deliver(input, submissionId, context)
    const threadId = this.requireThread()
    try {
      const response = await this.host.rpc.request<TurnSteerResponse>('turn/steer', {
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
        requestedEffort: this.settings.effort ?? null,
        ...(submissionId ? { clientUserMessageId: submissionId } : {}),
      })
    } catch (error) {
      // The turn ended between our check and codex's (codex knows none): the text starts a new one.
      if (error instanceof JsonRpcError && (this.turn.id !== turnId || noActiveTurn(error))) {
        if (this.turn.id === turnId) this.turn.id = null
        return this.deliver(input, submissionId, context)
      }
      // Any other answer is codex's no (a review or compaction turn): not delivered.
      throw error instanceof JsonRpcError ? new SteerRefused(error.message) : error
    }
  }
}
