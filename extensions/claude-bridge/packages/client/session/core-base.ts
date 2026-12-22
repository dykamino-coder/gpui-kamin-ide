import { writeFrame, type EncodedFrame } from '../transport/frames.js'
import type { ClientMessage } from './client-frames.js'
// The lifecycle half of SessionCore: the link, the desk, the conversation
// identity and the refusals that hold a reconnect; connect, rebind, the
// user's way out of a failing resume, and what a close means.
import { SESSION_TAKEN_CLOSE_CODE, SESSION_TAKEN_NOTICE } from '../transport/policy.js'
import { SessionLink } from '../transport/link.js'
import type { LinkHost } from '../transport/link-host.js'
import type { LinkLiveness } from '../transport/liveness.js'
import type { SessionSocket, SocketFactory } from '../transport/socket.js'
import type { CoreHost, IdentityChoice } from './core-host.js'
import { SubmissionDesk } from './desk.js'
import { ConversationIdentity, type IdentityRecord } from './identity.js'

export type Frame = { type: string; [field: string]: unknown }

export class CoreBase<S extends SessionSocket, M extends { type: string }> {
  readonly link: SessionLink<S, M>
  readonly desk: SubmissionDesk
  readonly identity: ConversationIdentity
  /** A refusal the server says would repeat (`session:error` retry:false, a
   *  chat taken by another window): held until an explicit connect or retry. */
  heldRefusal: string | null = null
  /** A rebind waits for the server to hand off the session's queue. */
  handoffWait?: { sessionId?: string | undefined; finish: (transferable?: string[], acknowledged?: boolean) => void } | undefined
  reconnectAfterHandoff = false
  /** The current socket was dialed by the reconnect timer, not by a person or a view. */
  automatic = false
  /** The server session the last confirmed socket belonged to (a create names it). */
  authenticatedSessionId: string | undefined

  constructor(
    protected readonly host: CoreHost<S, M>,
    socket: SocketFactory<S>,
    conversationId: string | null,
    log?: (entry: IdentityRecord) => void,
    /** Liveness probe period and dead window (HEARTBEAT_* by default). */
    heartbeat?: LinkLiveness,
  ) {
    this.identity = new ConversationIdentity(conversationId, log)
    this.link = new SessionLink(socket, this.linkHost(), heartbeat)
    this.desk = new SubmissionDesk({
      emit:(update) => host.desk.emit(update),
      keep: (id, text, drafts) => host.desk.keep(id, text, drafts),
      resubmit: (text, id, original) => host.desk.resubmit(text, id, original),
      closed: () => host.desk.closed(),
      ready: () => host.desk.ready(),
      transmit: (frame) => this.link.transmit(frame),
      send: (frame) => this.send(frame),
      refusing: () => !!this.identity.hold || !!this.handoffWait,
      holdFor: () => this.identity.holdFor(this.link.intentional),
    })
  }

  /** A frame for the server; refused while the identity is on hold (except a resume). */
  send(frame: ClientMessage): boolean {
    if (this.identity.hold && frame.type !== 'session:resume') return false
    return this.link.send(frame)
  }
  /** A raw frame; on hold only the session start and end go out. */
  sendRaw(frame: ClientMessage): void {
    if (this.identity.hold && !['session:create', 'session:resume', 'session:end'].includes(String(frame.type))) return
    // The link writes only to an open socket, through the contract's serializer.
    this.link.send(frame)
  }

  /** A serialized frame on the open socket (tool results), refused on hold;
   *  false when it cannot go now. */
  sendSerialized(frame: EncodedFrame): boolean {
    const socket = this.link.socket
    if (!socket || !this.link.open || this.identity.hold) return false
    try {
      writeFrame(socket, frame)
      return true
    } catch {
      return false
    }
  }

  connect(): void {
    if (this.handoffWait) {
      this.reconnectAfterHandoff = true
      return
    }
    if (this.host.disposed()) return
    // A manual retry can race the backoff after close already cleared the socket.
    // Retire that timer before opening a replacement, even if construction fails.
    this.link.cancelReconnect()
    if (this.link.socket) this.host.disconnect({})
    this.link.connect(this.host.endpoint())
  }

  /** Every connect the core starts itself goes through the host's entry, if it has one. */
  private redial(): void {
    if (this.host.connect) this.host.connect()
    else this.connect()
  }

  /** Manual reconnect: a live session first hands off its queue, then the replacement opens. */
  reconnect(): void {
    if (this.host.disposed()) return
    if (this.handoffWait) {
      this.reconnectAfterHandoff = true
      return
    }
    if (this.link.open) {
      this.reconnectAfterHandoff = true
      this.disconnectForRebind()
      return
    }
    this.redial()
  }

  /** End the session, handing its queued messages to the next one first. */
  disconnectForRebind(): void {
    if (this.handoffWait) return
    this.link.intentional = true
    this.host.rebinding()
    this.link.cancelReconnect()
    const socket = this.link.socket
    if (!socket || !this.link.open) {
      this.desk.handoff.end([], false)
      this.host.disconnect({ endSession: true })
      return
    }
    const finish = (transferable?: string[], acknowledged = false) => {
      if (!this.handoffWait) return
      this.handoffWait = undefined
      this.desk.handoff.end(transferable ?? [], transferable !== undefined)
      // An acknowledged handoff needs local cleanup only. Never send a second end.
      this.host.disconnect({ endSession: true, linger: false, acknowledged })
      const reconnect = this.reconnectAfterHandoff
      this.reconnectAfterHandoff = false
      if (reconnect) this.redial()
    }
    this.handoffWait = { sessionId: this.host.sessionId(), finish }
    try {
      writeFrame(socket, { type: 'session:end', handoff: true })
    } catch {
      finish()
    }
  }

  /** Explicit user choice: bind this tab to a new conversation. */
  chooseNewConversation(): void {
    if (!this.identity.startNew()) return
    this.host.leavingConversation()
    this.heldRefusal = null
    this.host.closeChoice()
    this.link.establishFailures = 0
    this.link.attempt = 0
    this.link.cancelReconnect()
    const socket = this.link.socket
    // The open socket carries the new start: the server ends its session first.
    if (socket && this.link.open) this.host.start(socket)
    else this.reconnectNow()
  }

  /** Explicit user choice: resume the stored conversation again. */
  retryStoredConversation(): void {
    this.identity.retry()
    this.host.closeChoice()
    this.link.establishFailures = 0
    this.link.attempt = 0
    this.reconnectNow()
  }

  reconnectNow(): void {
    if (this.link.intentional) return
    this.heldRefusal = null
    this.link.cancelReconnect()
    // close → scheduleReconnect → the start with the current identity.
    if (this.link.socket) this.link.terminate()
    else this.redial()
  }

  /** The socket closed without this side asking. A chat taken by another
   *  window is not taken back by itself: the two windows would evict each
   *  other without end. It waits for the user's Retry, as any held refusal. */
  closedByPeer(code: number, reason: string): void {
    if (code === SESSION_TAKEN_CLOSE_CODE) this.heldRefusal = SESSION_TAKEN_NOTICE
    this.host.peerClosed(code, reason)
    this.link.scheduleReconnect()
  }

  protected offer(reason: IdentityChoice): void {
    if (this.identity.offer(reason)) this.host.offerChoice(reason)
  }

  /** Whether the next reconnect waits for the user instead of being scheduled. */
  private held(): boolean {
    if (this.heldRefusal !== null) {
      this.host.showHeld(this.heldRefusal)
      return true
    }
    if (!this.identity.parked) return false
    // INC-2026-0070: re-resuming would loop; a fresh session would silently rebind the tab.
    this.host.showParked(this.identity.hold !== null)
    return true
  }

  private linkHost(): LinkHost<S, M> {
    const host = this.host
    return {
      get label() {
        return host.label
      },
      connecting: () => {
        // An explicit connect is the user's retry of a held refusal.
        this.heldRefusal = null
        this.automatic = false
        host.connecting()
      },
      unreachable: (error) => host.socketError(error),
      opened: (socket) => host.opened(socket),
      dispatch: (frame) => host.dispatch(frame),
      // The close that follows an error owns the reconnect.
      failed: (error) => host.socketError(error),
      closed: (code, reason, intentional) => {
        host.socketClosed()
        if (this.handoffWait) return this.handoffWait.finish()
        if (intentional) return host.disconnected()
        // A close every retry would repeat (the host's choice) waits for the shell.
        const terminal = host.terminal?.(code)
        if (terminal) {
          this.heldRefusal = terminal
          return host.showHeld(terminal, code)
        }
        this.closedByPeer(code, reason)
      },
      established: () => host.authenticated(),
      holds: () => this.held(),
      retrying: (plan) => host.retrying(plan),
      redial: () => {
        if (!host.mayRedial()) return
        this.redial()
        this.automatic = true // after connecting(); the socket opens later
      },
      // Failures while RESUMING keep the stored id and only offer a fresh conversation.
      establishTimedOut: (failures) => {
        if (this.identity.establishTimedOut(failures)) this.offer('establish')
      },
      tick: () => host.tick?.(),
    }
  }
}
