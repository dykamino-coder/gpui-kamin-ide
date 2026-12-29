// One client socket and the chat bound to it. The handlers of its messages
// (session-ws-dispatch.ts) work on it through SocketContext.
import { WebSocket as WS } from 'ws'
import { sessionClosing } from '../hooks/session-end'
import { debugLog } from '../logging'
import type { DestroyReason } from '../logging/lifecycle'
import type { PtySession } from '../types/pty'
import { runtimeCounter } from '../utils/runtime-counters'
import { OpeningAgentPreview } from './opening-agent-preview'
import { isDisposableUnattached } from './session-disposable'
import { sendSessionError } from './session-error'
import { destroySession, detachSession, getSession, hibernateSession } from './session-manager'
import { PendingDelivery } from './session-pending-delivery'
import { startupScope } from './session-startup'
import type { SleepingChat } from './session-wake'
import type { OpeningChat, SocketContext, SocketStartup } from './session-ws-context'
import { ConfigMailbox } from './session-ws-opening'
import { SocketSleep } from './session-ws-sleep'
import { WaitingLine } from './session-ws-waiting'
import { leaveToken, sessionSockets, tokenSockets } from './session-ws-sockets'
import { endSleepWindow } from './sleep-window'
import type { TranscriptSource } from './transcript-reader'

/** Source bytes one segment response may carry. The reply is a single frame by
 *  protocol and must stay well under the 16 MiB per-connection send cap. */
const SEGMENT_RESPONSE_MAX_BYTES = 8 * 1024 * 1024

/** session:resume in flight by `${tokenId}:${conversationId}`: concurrent
 *  resumes of one conversation go one after another (session-ws-resume-handlers.ts). */
const resumeLocks = new Map<string, Promise<void>>()
runtimeCounter('resumeLocks', () => resumeLocks.size)

export class ChatSocket implements SocketContext {
  authenticatedSessionId: string | null = null
  authenticatedUser: string | null = null
  authenticatedTokenId: string | null = null
  socketGone = false
  cliPending: string | null = null
  opening: OpeningChat | null = null
  startLost: string | null = null
  // Why the chat has no session after a restart that could start neither the
  // new nor the previous settings: messages that waited for it are refused
  // with this text, not with a fatal 'Not authenticated'.
  restartLost: string | null = null
  openingTranscript: TranscriptSource | undefined
  readonly openingAgent = new OpeningAgentPreview()
  readonly configMailbox = new ConfigMailbox()
  readonly deliveries: PendingDelivery
  readonly sleep: SocketSleep
  readonly line = new WaitingLine()
  readonly liveAttach: SocketContext['liveAttach']
  readonly sessionWsMap = sessionSockets
  readonly tokenWsMap = tokenSockets
  readonly resumeLocks = resumeLocks
  readonly SEGMENT_RESPONSE_MAX_BYTES = SEGMENT_RESPONSE_MAX_BYTES
  private switching: Promise<unknown> | null = null
  private starting: SocketStartup | undefined

  constructor(readonly ws: WS) {
    this.deliveries = new PendingDelivery(ws)
    this.liveAttach = { ws, mailbox: this.configMailbox, sockets: sessionSockets, tokenSockets }
    this.sleep = new SocketSleep(this)
  }

  /** The socket can take frames. */
  get open(): boolean {
    return !this.socketGone && this.ws.readyState === WS.OPEN
  }

  /** The chat is awake here: another socket may have taken its session over. */
  get bound(): boolean {
    return this.authenticatedSessionId !== null && sessionSockets.get(this.authenticatedSessionId) === this.ws
  }

  /** An engine switch (or a wake) replaces the chat's session; messages sent
   *  meanwhile wait for the new one instead of failing with 'Not authenticated'
   *  and dropping the socket. */
  get engineSwitch(): Promise<unknown> | null {
    return this.switching
  }
  set engineSwitch(value: Promise<unknown> | null) {
    this.switching = value
    this.sleep.refresh()
  }

  get startGate(): Promise<unknown> | null {
    return this.opening?.gate ?? this.sleep.waking?.run ?? null
  }

  get startup(): SocketStartup | undefined {
    return this.starting
  }
  set startup(value: SocketStartup | undefined) {
    this.starting = value
    this.sleep.refresh()
  }

  /** Messages that wait for a start, by submission id: a failed start gives
   *  each its text back before the socket is closed. */
  get heldForStart(): Map<string, string> {
    return this.deliveries.held
  }
  returnHeldForStart(warning: string): void {
    this.deliveries.returnAll(warning)
  }

  get storedTranscript(): TranscriptSource | undefined {
    return this.sleep.asleep?.session.transcript ?? this.openingTranscript
  }
  fallAsleep(session: SleepingChat, show: () => void): void {
    this.sleep.fallAsleep(session, show)
  }
  get asleep(): SocketSleep['asleep'] {
    return this.sleep.asleep
  }
  wake(): Promise<boolean> {
    return this.sleep.wake(true)
  }
  join(live: PtySession): void {
    this.sleep.join(live)
  }
  leaveSleep(): void {
    if (this.sleep.asleep) endSleepWindow(this.sleep.asleep.session)
    this.sleep.moved()
  }
  showAsleep(): void {
    this.sleep.show()
  }

  beginStartup(reason: DestroyReason): SocketStartup {
    this.endStartup('replaced', reason)
    return (this.starting = startupScope())
  }

  cancelStartup(reason: SocketStartup['reason']): void {
    this.openingAgent.stop()
    this.configMailbox.reset()
    this.endStartup(reason, reason === 'ended' ? 'explicit_end' : undefined)
    this.startup = undefined
  }

  private endStartup(reason: SocketStartup['reason'], destroyReason: DestroyReason | undefined): void {
    const { starting } = this
    if (!starting) return
    starting.reason ??= reason
    starting.destroyReason ??= destroyReason
    starting.abort()
    starting.dispose()
  }

  ownsStartup(operation: SocketStartup): boolean {
    return this.starting === operation && !operation.reason && this.open
  }

  releaseLateSession(session: PtySession, operation: SocketStartup): void {
    // A newer socket may already have stolen this registered session.
    if (session.ws !== this.ws || (sessionSockets.get(session.id) ?? this.ws) !== this.ws) return
    // Nobody spoke to it yet, and the client is not told: its chat goes on with another engine.
    if (operation.destroyReason === 'engine_switch') operation.stopping = hibernateSession(session.id)
    else if (operation.reason === 'ended' || operation.reason === 'replaced')
      destroySession(session.id, operation.destroyReason)
    // A session that finished starting after its socket left was never
    // delivered to any client. One that carries no conversation (a new
    // chat nobody wrote into) cannot be resumed by any client: the grace
    // window only kept a live engine nobody would attach, counted against
    // the token's session limit. A resumed or continued one keeps it.
    else if ((!operation.reason && operation.signal.aborted) || isDisposableUnattached(session))
      destroySession(session.id, 'startup_unclaimed')
    else detachSession(session.id)
  }

  retireBinding(reason: DestroyReason): void {
    this.dropTokenIndex()
    if (this.bound) {
      const id = this.authenticatedSessionId!
      sessionSockets.delete(id)
      destroySession(id, reason)
    }
    this.authenticatedSessionId = null
    this.authenticatedUser = null
  }

  private dropTokenIndex(): void {
    if (this.authenticatedTokenId) leaveToken(this.authenticatedTokenId, this.ws)
    this.authenticatedTokenId = null
  }

  readonly sendError: typeof sendSessionError = (socket, error, code, reason, retry) => {
    const id = this.authenticatedSessionId
    const session = id && sessionSockets.get(id) === socket ? getSession(id) : undefined
    if (!session) return sendSessionError(socket, error, code, reason, retry)
    const { done } = sessionClosing(session)
    this.retireBinding('explicit_end')
    void done.then(() => sendSessionError(socket, error, code, reason, retry))
  }

  /** Teardown for close and error. A bare WS drop DETACHES the session (grace
   *  window awaiting reattach) instead of killing the CLI: an instant
   *  destroySession here was the root cause of JSONL corruption (mid-write
   *  kill + instant-reconnect double writer). */
  gone(allowed?: number): void {
    this.socketGone = true
    this.cancelStartup('disconnected')
    this.dropTokenIndex()
    if (this.sleep.leave()) return
    const id = this.authenticatedSessionId
    // Another WS may have taken over this session (reattach steal): this
    // socket's teardown must not touch it.
    if (id && this.bound) {
      debugLog('Session WS disconnected — detaching', { sessionId: id, userName: this.authenticatedUser })
      sessionSockets.delete(id)
      const session = getSession(id)
      if (session) leaveToken(session.tokenId, this.ws)
      detachSession(id, allowed)
    }
    this.authenticatedSessionId = null
  }
}
