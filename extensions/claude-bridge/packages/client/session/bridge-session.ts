// BridgeSession: one chat on a Bridge server for any shell (script, service, page).
// It runs the same SessionCore as a KaminIDE tab, with the simplest policy:
// resume the known conversation after every reconnect, deny unanswered tool
// calls, show every decision as a SessionState.
import type { SubmissionUpdate } from '@kamin/bridge-submissions'
import { sessionEndpoint } from '../transport/endpoint.js'
import type { ServerFrame } from '../transport/frames.js'
import { INVALID_TOKEN_CLOSE_CODE } from '../transport/policy.js'
import { webSocketFactory, type SessionSocket } from '../transport/socket.js'
import { SessionCore } from './core.js'
import type { CoreHost } from './core-host.js'
import type { SubmissionAction } from './desk.js'
import { CLOSED_WARNING } from './outbox.js'
import type { BridgeSessionOptions, SessionState } from './session-types.js'
import { RESUME_KEEPS_FAILING, SessionConversation, STILL_RESUMING } from './session-conversation.js'
import { closedState, heldState, INVALID_TOKEN_NOTICE, NOT_FOUND_NOTICE, refusalOf, retryingState, untilReady } from './session-gate.js'
import { SessionHistory } from './session-history.js'
import { answerToolCall } from './tool-call.js'
import { Channel, describe, newId, reportListenerError, untilFinal, type Unsubscribe } from './util.js'

export class BridgeSession {
  private readonly core: SessionCore<SessionSocket, ServerFrame>
  /** Paged history: ask for older pages and archived segments, hear them. */
  readonly history: SessionHistory
  /** The conversation this session is bound to (KaminIDE's identity rules) and the way out of it. */
  readonly conversation: SessionConversation
  private current: SessionState = { status: 'disconnected' }
  private ended = false
  private token: string
  /** A new conversation on a new socket names no previous session: the server would continue it. */
  private leaving = false
  // A listener that throws is reported here; the session's own work goes on.
  private readonly faults = new Channel<unknown>(() => {})
  private readonly fault = (error: unknown) => (this.faults.size ? this.faults.emit(error) : reportListenerError(error))
  private readonly states = new Channel<SessionState>(this.fault)
  private readonly receipts = new Channel<SubmissionUpdate>(this.fault)
  private readonly frames = new Channel<ServerFrame>(this.fault)

  constructor(private readonly options: BridgeSessionOptions) {
    this.token = options.token
    const socket = options.socket ?? webSocketFactory()
    this.core = new SessionCore(this.coreHost(), socket, options.conversationId ?? null, undefined, options.heartbeat)
    this.conversation = new SessionConversation(this.core.identity, {
      startNew: () => this.core.chooseNewConversation(),
      retry: () => this.core.retryStoredConversation(),
    })
    this.history = new SessionHistory((frame) => this.core.link.send(frame), this.fault)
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

  /** Resolves when the server confirmed the session; rejects on a refusal that
   *  would repeat, on close() or after `timeoutMs`. */
  ready(timeoutMs = 30_000): Promise<{ sessionId: string }> {
    const session = { current: () => this.current, ended: () => this.ended, onState: this.onState.bind(this) }
    return untilReady(session, timeoutMs)
  }

  /** Send one message. Returns its id, or null when it was returned at once
   *  (the receipt listeners got the `cancelled` row with the reason). While the
   *  known conversation reconnects the message waits, up to a minute. */
  submit(text: string, options: { id?: string; original?: unknown } = {}): string | null {
    const id = options.id ?? newId()
    return this.core.desk.submit(text, id, options.original) ? id : null
  }

  /** The final receipt of `id` (read, cancelled, fallback or a refusal). */
  settled(id: string, timeoutMs = 120_000): Promise<SubmissionUpdate> {
    return untilFinal(this.receipts, id, timeoutMs)
  }

  action(id: string, action: SubmissionAction): void {
    this.core.desk.action(id, action, this.current.status === 'authenticated')
  }

  interrupt(): void {
    this.core.send({ type: 'session:interrupt' })
  }

  /** One raw protocol frame; false when no open session socket took it. */
  send(frame: { type: string; [field: string]: unknown }): boolean {
    return this.core.send(frame)
  }

  /** Lose the transport as a network fault would; the session reconnects and resumes. */
  drop(): void {
    this.core.link.terminate()
  }

  /** End the client. `endSession` (default) also ends the server's CLI; held
   *  messages come back as cancelled rows. */
  close(options: { endSession?: boolean } = {}): void {
    if (this.ended) return
    this.core.link.halt()
    if (options.endSession !== false) this.core.link.send({ type: 'session:end' })
    this.core.link.teardown()
    this.core.desk.returnHeld(CLOSED_WARNING)
    this.ended = true
    this.setState({ status: 'disconnected' })
  }

  onState(listener: (state: SessionState) => void): Unsubscribe {
    return this.states.on(listener)
  }
  /** Every row change: server receipts and rows this client returned or holds. */
  onReceipt(listener: (update: SubmissionUpdate) => void): Unsubscribe {
    return this.receipts.on(listener)
  }
  /** Every server frame, after the session handled it. */
  onMessage(listener: (frame: ServerFrame) => void): Unsubscribe {
    return this.frames.on(listener)
  }
  /** Errors thrown by this session's listeners (else they go to console.error). */
  onListenerError(listener: (error: unknown) => void): Unsubscribe {
    return this.faults.on(listener)
  }

  /** The session start on `socket`: resume the bound conversation, or create one. */
  private start(fresh = false): void {
    const previous = this.leaving && fresh ? undefined : this.core.authenticatedSessionId
    this.core.link.send(this.conversation.startFrame({ ...this.options, token: this.token }, previous))
    this.core.link.armEstablish()
  }

  /** The frames the core left to the shell. */
  private dispatch(received: ServerFrame): void {
    // Handoff, receipts and a resume the server could not find are the core's.
    const frame = this.core.receive(received)
    if (!frame) return this.frames.emit(received)
    const core = this.core
    if (frame.type === 'session:created' || frame.type === 'session:started') {
      this.leaving = false
      this.setState({ status: 'authenticated', sessionId: String(frame.sessionId) })
      core.link.confirmed()
      core.link.armStability()
      if (frame.type === 'session:created') {
        core.identity.created()
        core.confirmed()
        core.reattached()
      }
    } else if (frame.type === 'session:conversation-id' && typeof frame.conversationId === 'string') {
      // Stale and repeated announcements never move the session (ConversationIdentity).
      const { revision, sessionId } = frame as { revision?: number; sessionId?: string }
      core.adopt(frame.conversationId, revision, sessionId)
    } else if (frame.type === 'session:submission') this.receipts.emit(frame as unknown as SubmissionUpdate)
    else if (frame.type === 'session:exit' && this.sessionId && (frame.sessionId ?? this.sessionId) === this.sessionId) {
      // Not a session this socket replaced. One fast resumed exit too many parks until the shell chooses.
      core.exited()
      if (core.identity.parked) this.setState(heldState(RESUME_KEEPS_FAILING, 'parked'))
      else {
        this.setState({ status: 'disconnected' })
        core.link.scheduleReconnect()
      }
    } else if (frame.type === 'session:error' && frame.fatal !== false) {
      if (frame.retry === false) core.heldRefusal = String(frame.error)
      const held = frame.retry === false ? { refusal: 'rejected' as const } : {}
      this.setState({ ...this.current, status: 'error', error: String(frame.error), ...held })
      core.link.socket?.close(1011, 'Session error')
    } else if (frame.type === 'mcp:call') void answerToolCall(frame, this.options.toolCall, (reply) => core.send(reply))
    else this.history.receive(frame)
    this.frames.emit(frame)
  }

  private coreHost(): CoreHost<SessionSocket, ServerFrame> {
    const label = this.options.label ?? 'session'
    return {
      label,
      endpoint: () => sessionEndpoint(this.options.serverUrl),
      disposed: () => this.ended,
      sessionId: () => this.sessionId,
      authenticated: () => this.current.status === 'authenticated',
      connecting: () => this.setState({ status: 'connecting' }),
      socketError: (error) => this.setState({ ...this.current, status: 'error', error: describe(error) }),
      opened: () => {
        this.setState({ status: 'connected' })
        this.start(true)
      },
      // A new conversation on the open socket: the server ends its session first.
      start: () => {
        this.setState({ status: 'connected' })
        this.start()
      },
      dispatch: (frame) => this.dispatch(frame),
      socketClosed: () => {},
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
      },
      conversationReset: (kind) => kind !== 'not-found' && this.history.reset(), // the old history goes at once
      adopted: () => {},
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
        closed: () => this.ended,
        ready: () => this.current.status === 'authenticated' && this.core.link.open,
      },
    }
  }

  private setState(state: SessionState): void {
    this.current = state
    this.states.emit({ ...state })
  }
}
