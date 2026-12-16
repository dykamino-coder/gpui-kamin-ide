// BridgeSession: one chat on a Bridge server for any shell (script, service, page).
// It composes the link and desk both Bridge hosts use, with the simplest policy:
// resume the known conversation after every reconnect, deny unanswered tool calls.
import type { SubmissionUpdate } from '@kamin/bridge-submissions'
import { sessionEndpoint } from '../transport/endpoint.js'
import type { ServerFrame } from '../transport/frames.js'
import { SessionLink } from '../transport/link.js'
import type { LinkHost } from '../transport/link-host.js'
import { SESSION_TAKEN_CLOSE_CODE, SESSION_TAKEN_NOTICE } from '../transport/policy.js'
import { webSocketFactory, type SessionSocket } from '../transport/socket.js'
import { SubmissionDesk, type DeskHost, type ReceiptFrame, type SubmissionAction } from './desk.js'
import { CLOSED_WARNING } from './outbox.js'
import type { BridgeSessionOptions, SessionState } from './session-types.js'
import { SessionHistory } from './session-history.js'
import { sessionStartFrame } from './start.js'
import { answerToolCall } from './tool-call.js'
import { describe, newId, subscribe, untilState, type Unsubscribe } from './util.js'

const FINAL = new Set(['read', 'cancelled', 'fallback'])

export class BridgeSession {
  private readonly link: SessionLink<SessionSocket>
  private readonly desk: SubmissionDesk
  /** Paged history: ask for older pages and archived segments, hear them. */
  readonly history: SessionHistory
  private current: SessionState = { status: 'disconnected' }
  private conversation: string | null
  private lastSessionId: string | undefined
  private heldError: string | null = null
  private ended = false
  private readonly states = new Set<(state: SessionState) => void>()
  private readonly receipts = new Set<(update: SubmissionUpdate) => void>()
  private readonly frames = new Set<(frame: ServerFrame) => void>()

  constructor(private readonly options: BridgeSessionOptions) {
    this.conversation = options.conversationId ?? null
    const host: LinkHost<SessionSocket> = {
      label: options.label ?? 'session',
      connecting: () => this.setState({ status: 'connecting' }),
      unreachable: (error) => this.setState({ status: 'error', error: describe(error) }),
      opened: () => this.opened(),
      dispatch: (frame) => this.dispatch(frame),
      failed: (error) => this.setState({ ...this.current, status: 'error', error: describe(error) }),
      closed: (code, reason, intentional) => this.closed(code, reason, intentional),
      established: () => this.current.status === 'authenticated',
      holds: () => this.holds(),
      retrying: ({ delay, attempt, at }) => {
        const error = `Reconnecting... (attempt ${attempt}, ${Math.round(delay / 1000)}s)`
        this.setState({ status: 'connecting', error, nextRetryAt: at, retryAttempt: attempt })
      },
      redial: () => this.connect(),
    }
    this.link = new SessionLink(options.socket ?? webSocketFactory(), host)
    const desk: DeskHost = {
      emit: (update) => this.publish(update),
      keep: () => {}, // the returned row carries the text; this client keeps no composer
      transmit: (frame) => this.link.transmit(frame),
      send: (frame) => void this.link.send(frame),
      resubmit: (text, id, original) => void this.desk.submit(text, id, original),
      closed: () => this.ended,
      refusing: () => false,
      ready: () => this.current.status === 'authenticated' && this.link.open,
      holdFor: () => (this.link.intentional ? null : this.conversation),
    }
    this.desk = new SubmissionDesk(desk)
    this.history = new SessionHistory((frame) => this.link.send(frame))
  }

  get state(): SessionState {
    return { ...this.current }
  }
  get sessionId(): string | undefined {
    return this.current.status === 'authenticated' ? this.current.sessionId : undefined
  }
  get conversationId(): string | null {
    return this.conversation
  }

  /** Open the session socket; reconnects by itself until close(). */
  connect(): void {
    if (this.ended) return
    this.link.cancelReconnect()
    if (this.link.socket) {
      this.link.halt()
      this.link.teardown()
    }
    this.heldError = null
    this.link.connect(sessionEndpoint(this.options.serverUrl))
  }

  /** Resolves when the server confirmed the session; rejects on a refusal that
   *  would repeat, on close() or after `timeoutMs`. */
  ready(timeoutMs = 30_000): Promise<{ sessionId: string }> {
    return untilState<SessionState, { sessionId: string }>({
      current: () => this.current,
      subscribe: (listener) => this.onState(listener),
      timeoutMs,
      what: 'session',
      accept: (state) => (state.status === 'authenticated' && state.sessionId ? { sessionId: state.sessionId } : undefined),
      // A refusal that would repeat, or close(): waiting longer cannot help.
      hopeless: (state) => this.ended || (state.status === 'error' && this.heldError !== null),
      reason: (state) => state.error,
    })
  }

  /** Send one message. Returns its id, or null when it was returned at once
   *  (the receipt listeners got the `cancelled` row with the reason). While the
   *  known conversation reconnects the message waits, up to a minute. */
  submit(text: string, options: { id?: string; original?: unknown } = {}): string | null {
    const id = options.id ?? newId()
    return this.desk.submit(text, id, options.original) ? id : null
  }

  /** The final receipt of `id` (read, cancelled, fallback or a refusal). */
  settled(id: string, timeoutMs = 120_000): Promise<SubmissionUpdate> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off()
        reject(new Error(`No final receipt for ${id} within ${timeoutMs} ms`))
      }, timeoutMs)
      const off = this.onReceipt((update) => {
        if (update.id !== id || (!FINAL.has(update.state ?? '') && !update.rejected)) return
        clearTimeout(timer)
        off()
        resolve(update)
      })
    })
  }

  action(id: string, action: SubmissionAction): void {
    this.desk.action(id, action, this.current.status === 'authenticated')
  }

  interrupt(): void {
    this.link.send({ type: 'session:interrupt' })
  }

  /** One raw protocol frame; false when no open session socket took it. */
  send(frame: { type: string; [field: string]: unknown }): boolean {
    return this.link.send(frame)
  }

  /** Lose the transport as a network fault would; the session reconnects and resumes. */
  drop(): void {
    this.link.terminate()
  }

  /** End the client. `endSession` (default) also ends the server's CLI; held
   *  messages come back as cancelled rows. */
  close(options: { endSession?: boolean } = {}): void {
    if (this.ended) return
    this.link.halt()
    if (options.endSession !== false) this.link.send({ type: 'session:end' })
    this.link.teardown()
    this.desk.returnHeld(CLOSED_WARNING)
    this.ended = true
    this.setState({ status: 'disconnected' })
  }

  onState(listener: (state: SessionState) => void): Unsubscribe {
    return subscribe(this.states, listener)
  }
  /** Every row change: server receipts and rows this client returned or holds. */
  onReceipt(listener: (update: SubmissionUpdate) => void): Unsubscribe {
    return subscribe(this.receipts, listener)
  }
  /** Every server frame, after the session handled it. */
  onMessage(listener: (frame: ServerFrame) => void): Unsubscribe {
    return subscribe(this.frames, listener)
  }

  private opened(): void {
    this.setState({ status: 'connected' })
    const { conversation, lastSessionId: previousSessionId, options: { token, cwd, engine, model } } = this
    const fields = { ...(engine ? { engine } : {}), ...(model && !conversation ? { model } : {}), ...this.options.start?.() }
    // One server session per client: a create names the session this client had.
    this.link.send(sessionStartFrame({ token, cwd, conversationId: conversation, previousSessionId, fields }))
    this.link.armEstablish()
  }

  private dispatch(frame: ServerFrame): void {
    let shown = frame
    if (frame.type === 'session:created' && frame.resumeNotFound) {
      this.link.send({ type: 'session:end' })
      this.notFound()
    } else if (frame.type === 'session:resume-not-found') this.notFound()
    else if (frame.type === 'session:created' || frame.type === 'session:started') {
      const sessionId = String(frame.sessionId)
      const same = sessionId === this.lastSessionId
      this.lastSessionId = sessionId
      this.setState({ status: 'authenticated', sessionId })
      this.link.confirmed()
      this.link.armStability()
      if (frame.type === 'session:created') {
        this.desk.reattach(same)
        this.desk.flush(this.conversation)
      }
    } else if (frame.type === 'session:conversation-id' && typeof frame.conversationId === 'string') {
      this.conversation = frame.conversationId
      if (frame.revision !== undefined)
        this.link.send({ type: 'session:conversation-id-ack', sessionId: frame.sessionId, conversationId: frame.conversationId, revision: frame.revision })
    } else if (frame.type === 'session:submission') {
      shown = this.desk.receipt(frame as unknown as ReceiptFrame) as unknown as ServerFrame
      this.publish(shown as unknown as SubmissionUpdate)
    } else if (frame.type === 'session:exit') {
      this.setState({ status: 'disconnected' })
      this.link.scheduleReconnect()
    } else if (frame.type === 'session:error' && frame.fatal !== false) {
      if (frame.retry === false) this.heldError = String(frame.error)
      this.setState({ ...this.current, status: 'error', error: String(frame.error) })
      this.link.socket?.close(1011, 'Session error')
    } else if (frame.type === 'mcp:call') void answerToolCall(frame, this.options.toolCall, (reply) => this.link.send(reply))
    else this.history.receive(frame)
    for (const listener of [...this.frames]) listener(shown)
  }

  private notFound(): void {
    this.heldError = 'The conversation to resume was not found on the server'
    this.link.cancelReconnect()
    this.link.clearEstablish()
    this.setState({ status: 'error', error: this.heldError })
  }

  private closed(code: number, reason: string, intentional: boolean): void {
    if (intentional) {
      this.setState({ status: 'disconnected' })
      return
    }
    if (code === SESSION_TAKEN_CLOSE_CODE) this.heldError = SESSION_TAKEN_NOTICE
    this.setState({ status: 'disconnected', closeCode: code, error: reason ? `Connection closed (code ${code})` : undefined })
    this.link.scheduleReconnect()
  }

  private holds(): boolean {
    if (this.heldError === null) return false
    this.setState({ status: 'error', error: this.heldError })
    return true
  }

  private setState(state: SessionState): void {
    this.current = state
    for (const listener of [...this.states]) listener({ ...state })
  }

  private publish(update: SubmissionUpdate): void {
    for (const listener of [...this.receipts]) listener(update)
  }
}
