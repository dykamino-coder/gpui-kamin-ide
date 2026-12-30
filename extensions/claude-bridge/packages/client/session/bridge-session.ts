import type { ClientMessage } from './client-frames.js'
// BridgeSession: one chat on a Bridge server for any shell (script, service, page).
// It runs the same SessionCore as a KaminIDE tab, with the simplest policy:
// resume the known conversation after every reconnect, deny unanswered tool
// calls, show every decision as a SessionState.
import type { SubmissionUpdate } from '@kamin/bridge-submissions'
import { sessionEndpoint } from '../transport/endpoint.js'
import type { ServerFrame } from '../transport/frames.js'
import { INVALID_TOKEN_CLOSE_CODE } from '../transport/policy.js'
import { webSocketFactory, type SessionSocket } from '../transport/socket.js'
import { SessionProtocol } from './core.js'
import type { CoreHost } from './core-host.js'
import { RETURNED_BY_ESCAPE, type SubmissionAction } from './desk.js'
import { CLOSED_WARNING } from './outbox.js'
import type { BridgeSessionOptions, SessionState } from './session-types.js'
import { SessionReplies, type AssistantReply } from './replies.js'
import { SessionEvents } from './session-events.js'
import { RESUME_KEEPS_FAILING, SessionConversation, STILL_RESUMING, type ConversationView } from './session-conversation.js'
import { dispatchFrame, type FrameTarget } from './session-frames.js'
import { closedState, failedState, heldState, INVALID_TOKEN_NOTICE, NOT_FOUND_NOTICE, refusalOf, retryingState } from './session-gate.js'
import { SessionHistory, type SessionHistoryView } from './session-history.js'
import { untilAnswer, untilReady } from './session-waits.js'
import { SessionToolCalls } from './tool-calls.js'
import { describe, newId } from './util.js'
import { Lifetime, type WaitOptions } from './wait.js'

export class BridgeSession extends SessionEvents {
  private readonly core: SessionProtocol<SessionSocket, ServerFrame>
  /** Paged history: ask for older pages and archived segments, hear them. */
  readonly history: SessionHistoryView
  /** The conversation this session is bound to (KaminIDE's identity rules) and the way out of it. */
  readonly conversation: ConversationView
  private current: SessionState = { status: 'disconnected' }
  /** Ends at close(): every wait still open fails with `closed`. */
  private readonly life = new Lifetime()
  private token: string
  /** A new conversation on a new socket names no previous session: the server would continue it. */
  private leaving = false
  /** The ask() in progress: the next one sends its message after it ends. */
  private asking: Promise<unknown> = Promise.resolve()
  private asks = 0
  private readonly tools: SessionToolCalls
  private readonly pager: SessionHistory
  private readonly bond: SessionConversation
  protected readonly replies: SessionReplies
  private readonly target: FrameTarget
  /** First naming and reconnecting keep the same conversation. */
  private conversationLife = new Lifetime()

  private leaveConversation(): void {
    const previous = this.conversationLife
    this.conversationLife = new Lifetime()
    previous.end('The session left the conversation before the answer came')
  }

  constructor(private readonly options: BridgeSessionOptions) {
    super()
    this.token = options.token
    const socket = options.socket ?? webSocketFactory()
    this.core = new SessionProtocol(this.coreHost(), socket, options.conversationId ?? null, undefined, options.heartbeat)
    const conversation = (this.conversation = this.bond = new SessionConversation(this.core.identity, {
      startNew: () => this.core.chooseNewConversation(),
      retry: () => this.core.retryStoredConversation(),
    }, this.life))
    // Page requests go the way every frame does: refused while the identity is on hold.
    const history = (this.history = this.pager = new SessionHistory((frame) => this.core.send(frame), this.life, this.fault))
    this.replies = new SessionReplies({ conversationId: () => conversation.id, replayComplete: () => history.replayComplete }, this.fault)
    this.tools = new SessionToolCalls(options.toolCall, (frame) => this.core.sendSerialized(frame), (frame) => this.core.send(frame))
    this.target = {
      core: this.core, conversation, tools: this.tools, history, receipts: this.receipts, replies: this.replies,
      current: () => this.current, setState: (state) => this.setState(state),
      started: () => (this.leaving = false), emit: (frame) => this.frames.emit(frame),
    }
  }

  get state(): SessionState {
    return { ...this.current }
  }
  get sessionId(): string | undefined {
    return this.current.status === 'authenticated' ? this.current.sessionId : undefined
  }
  get conversationId(): string | null {
    return this.conversation.id
  }
  /** The engine is in a turn. */
  get working(): boolean {
    return this.replies.working
  }

  /** Open the session socket; reconnects by itself until close(). */
  connect(): void {
    this.core.connect()
  }

  /** Connect again with a new token (after the server refused the last one). */
  reauthenticate(token: string): void {
    this.token = token
    this.core.link.attempt = 0
    this.connect()
  }

  /** Resolves when the server confirmed the session. Rejects with a
   *  SessionError: `refused` (a refusal that would repeat), `timeout` (30 s
   *  by default), `aborted` or `closed`. */
  ready(options: WaitOptions = {}): Promise<{ sessionId: string }> {
    return untilReady({ current: () => this.current, onState: this.onState.bind(this) }, this.life, options)
  }

  /** Send one message and wait for its answer: the engine's last committed
   *  reply of the turn that took it. Rejects with a SessionError: `returned`
   *  (the message came back unsent), `timeout` (10 min by default),
   *  `aborted` or `closed`. The message goes only for a live wait: an
   *  aborted signal or a closed session sends nothing. Aborting after it went
   *  stops only the wait; the engine still answers it (escape() stops the turn).
   *  Asks go one at a time: a second ask() sends its message once the first
   *  ended, and its timeout counts from then. Leaving the conversation rejects
   *  running and queued asks with `changed`. A submit() taken by the same turn
   *  shares that turn's answer. */
  ask(text: string, options: WaitOptions & { id?: string } = {}): Promise<AssistantReply> {
    const id = options.id ?? newId()
    const conversation = this.conversationLife
    const answer = (): Promise<AssistantReply> =>
      untilAnswer(
        id,
        {
          onReceipt: this.onReceipt.bind(this),
          conversation,
          replies: this.replies,
          conversationId: () => this.conversation.id,
          send: () => void this.submit(text, { id }),
        },
        this.life,
        options,
      )
    // One ask at a time: two messages taken by one turn would get one answer.
    // The first one listens and sends at once, as a lone ask always did.
    const turn = this.asks === 0 ? answer() : this.asking.then(answer, answer)
    this.asks += 1
    this.asking = turn.then(
      () => void (this.asks -= 1),
      () => void (this.asks -= 1),
    )
    return turn
  }

  /** Send one message. Returns its id, or null when it was returned at once:
   *  the receipt listeners got its `cancelled` row with the reason (after
   *  close() too). While the bound conversation reconnects the message waits,
   *  in order, until the session is back; escape() and close() return it. */
  submit(text: string, options: { id?: string; original?: unknown } = {}): string | null {
    const id = options.id ?? newId()
    if (this.life.ended) this.core.desk.refuse(id, text, CLOSED_WARNING, options.original)
    else if (this.core.desk.submit(text, id, options.original)) return id
    return null
  }

  /** The final receipt of `id` (read, cancelled, committed or a refusal), at
   *  once when it already came. Rejects with a SessionError: `timeout` (2 min
   *  by default), `aborted`, or `closed` when close() leaves it without one. */
  settled(id: string, options: WaitOptions = {}): Promise<SubmissionUpdate> {
    return this.receipts.settled(id, this.life, options)
  }

  /** A user action on a row. `close-dialog` names the dialog it closes: the
   *  row's `dialogEpoch`. A refused action comes to onActionRefused. */
  action(id: string, action: 'close-dialog', options: { dialogEpoch: string }): void
  action(id: string, action: Exclude<SubmissionAction, 'close-dialog'>): void
  action(id: string, action: SubmissionAction, options: { dialogEpoch?: string } = {}): void {
    this.core.desk.action(id, action, this.current.status === 'authenticated', options.dialogEpoch)
  }

  /** Escape: stop the turn and take back every message no engine has taken
   *  yet. Held ones come back from here, the server returns its own queue. */
  escape(): void {
    this.core.desk.returnHeld(RETURNED_BY_ESCAPE)
    this.core.send({ type: 'session:interrupt', returnQueue: true })
  }

  interrupt(): void {
    this.core.send({ type: 'session:interrupt' })
  }

  /** One raw protocol frame; false when no open session socket took it. */
  send(frame: ClientMessage): boolean {
    return this.core.send(frame)
  }

  /** Lose the transport as a network fault would; the session reconnects and resumes. */
  drop(): void {
    this.core.link.terminate()
  }

  /** End the client. `endSession` (default) also ends the server's CLI; held
   *  messages come back as cancelled rows. Every wait still open fails with
   *  `closed`, and no timer of the session is left. */
  close(options: { endSession?: boolean } = {}): void {
    if (this.life.ended) return
    this.core.link.halt()
    if (options.endSession !== false) this.core.link.send({ type: 'session:end' })
    this.core.link.teardown()
    this.core.desk.returnHeld(CLOSED_WARNING)
    this.life.end(CLOSED_WARNING)
    this.tools.dispose()
    this.setState({ status: 'disconnected' })
  }

  /** The session start on `socket`: resume the bound conversation, or create one. */
  private start(fresh = false): void {
    this.setState({ status: 'connected' })
    if (this.life.ended) return // closed from a state listener: no session starts
    const previous = this.leaving && fresh ? undefined : this.core.authenticatedSessionId
    this.core.link.send(this.bond.startFrame({ ...this.options, token: this.token }, previous))
    this.core.link.armEstablish()
  }

  private coreHost(): CoreHost<SessionSocket, ServerFrame> {
    const label = this.options.label ?? 'session'
    return {
      label,
      endpoint: () => sessionEndpoint(this.options.serverUrl),
      disposed: () => this.life.ended,
      sessionId: () => this.sessionId,
      authenticated: () => this.current.status === 'authenticated',
      connecting: () => this.setState({ status: 'connecting' }),
      socketError: (error) => this.setState(failedState(this.current, describe(error))),
      opened: () => this.start(true),
      // A new conversation on the open socket: the server ends its session first.
      start: () => this.start(),
      dispatch: (frame) => dispatchFrame(frame, this.target),
      socketClosed: () => this.tools.detached(),
      disconnected: () => this.setState({ status: 'disconnected' }),
      peerClosed: (code, reason) => this.setState(closedState(code, reason)),
      retrying: (plan) => this.setState(retryingState(plan)),
      mayRedial: () => true,
      terminal: (code) => (code === INVALID_TOKEN_CLOSE_CODE ? INVALID_TOKEN_NOTICE : undefined),
      showHeld: (error, closeCode) => this.setState(heldState(error, refusalOf(error), closeCode)),
      showParked: () => this.setState(heldState(RESUME_KEEPS_FAILING, 'parked')),
      showNotFound: () => {
        // Resuming again would be refused the same way: wait for the shell's choice.
        this.core.heldRefusal = NOT_FOUND_NOTICE
        this.setState(heldState(NOT_FOUND_NOTICE, 'not-found'))
      },
      // Reconnect goes on resuming; the shell sees the hint and may leave the conversation.
      offerChoice: (reason) => {
        if (reason === 'establish') this.setState({ ...this.current, error: STILL_RESUMING })
      },
      closeChoice: () => {},
      leavingConversation: () => {
        this.leaving = true
        this.leaveConversation()
      },
      conversationReset: (kind) => { // the old history and replies go at once
        this.replies.reset()
        if (kind !== 'not-found') this.pager.reset()
        // 'started-new' confirms the leave the user chose (announced above).
        if (kind === 'changed') this.leaveConversation()
      },
      adopted: () => this.bond.adopted(),
      detached: () => {},
      disconnect: () => {
        this.core.link.halt()
        this.core.link.teardown()
      },
      rebinding: () => {},
      desk: {
        emit: (update) => this.receipts.emit(update),
        keep: () => {}, // the returned row carries the text; this client keeps no composer
        resubmit: (text, id, original) => void this.core.desk.submit(text, id, original),
        closed: () => this.life.ended,
        ready: () => this.current.status === 'authenticated' && this.core.link.open,
      },
    }
  }

  private setState(state: SessionState): void {
    this.current = state
    this.states.emit({ ...state })
  }
}
