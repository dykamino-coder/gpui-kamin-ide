// SessionLink owns the socket of one Bridge session: opening it, the liveness
// and establish watchdogs, the stability-gated backoff and the reconnect timer.
// What a state means for the user (refusals, identity, views) stays with the
// owner, which the link calls through LinkHost.
import { serializeSubmissionFrame, type SubmissionWireVersion } from '@kamin/bridge-submissions'
import { DegradedFrames, describeLostFrame, LostFrames, readFrame, statedSubmissionWire, type ServerFrame } from './frames.js'
import type { LinkHost } from './link-host.js'
import {
  HEARTBEAT_DEAD_MS,
  HEARTBEAT_INTERVAL_MS,
  reconnectDelay,
  SESSION_ESTABLISH_TIMEOUT_MS,
  STABLE_RESET_MS,
} from './policy.js'
import { SOCKET_CONNECTING, SOCKET_OPEN, type SessionSocket, type SocketFactory, type SocketListener } from './socket.js'

export class SessionLink<S extends SessionSocket = SessionSocket, M extends { type: string } = ServerFrame> {
  /** The socket this link owns; null between connections. */
  socket: S | null = null
  /** Set by an intentional disconnect, cleared by the next connect. */
  intentional = false
  /** Reconnect attempts since the connection last proved stable. */
  attempt = 0
  /** Consecutive sessions not confirmed in time. */
  establishFailures = 0
  /** Last proof of life: a protocol ping/pong or any readable frame. */
  lastHeartbeatAt = 0
  reconnectTimer: ReturnType<typeof setTimeout> | null = null
  establishTimer: ReturnType<typeof setTimeout> | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private stabilityTimer: ReturnType<typeof setTimeout> | null = null
  /** Events of the owned socket go to `to`; a released socket is no longer heard. */
  private route: { to: SocketListener | null } | null = null
  private readonly lostFrames = new LostFrames()
  readonly degraded = new DegradedFrames()
  private peerWire: SubmissionWireVersion = 1 // the server's submission format, stated at each session start

  constructor(
    private readonly factory: SocketFactory<S>,
    private readonly host: LinkHost<S, M>,
  ) {}

  get open(): boolean {
    return this.socket?.readyState === SOCKET_OPEN
  }

  /** Open a socket to `url`. The owner has torn down the previous one. */
  connect(url: string): void {
    this.cancelReconnect()
    this.intentional = false
    this.host.connecting()
    const route: { to: SocketListener | null } = { to: null }
    const listener: SocketListener = {
      open: () => route.to?.open(),
      message: (raw) => route.to?.message(raw),
      alive: () => route.to?.alive(),
      close: (code, reason) => route.to?.close(code, reason),
      error: (error) => route.to?.error(error),
    }
    let socket: S
    try {
      socket = this.factory(url, listener)
    } catch (error) {
      this.host.unreachable(error)
      this.scheduleReconnect()
      return
    }
    this.socket = socket
    this.route = route
    route.to = {
      open: () => {
        this.startHeartbeat()
        this.host.opened(socket)
      },
      message: (raw) => this.receive(raw),
      alive: () => {
        this.lastHeartbeatAt = Date.now()
      },
      close: (code, reason) => this.closed(code, reason),
      error: (error) => this.host.failed(error),
    }
  }

  /** Take a socket that is already open (a handed-over transport, a test double). */
  adopt(socket: S | null): void {
    if (this.route) this.route.to = null
    this.route = null
    this.socket = socket
  }

  /** Stop hearing the owned socket and give it to the caller (it keeps it open). */
  release(): S | null {
    const socket = this.socket
    this.adopt(null)
    return socket
  }

  /** Intentional stop: no retry, no watchdog. The socket itself is closed by teardown(). */
  halt(): void {
    this.intentional = true
    this.cancelReconnect()
    this.stopHeartbeat()
    this.clearEstablish()
    this.clearStability()
  }

  /** Release the socket and close it if it is still open or opening. */
  teardown(): void {
    const socket = this.release()
    if (socket && (socket.readyState === SOCKET_OPEN || socket.readyState === SOCKET_CONNECTING)) socket.close()
  }

  /** Drop the socket at once; its close event drives the reconnect. */
  terminate(): void {
    const socket = this.socket
    try {
      if (socket?.terminate) socket.terminate()
      else socket?.close()
    } catch {
      /* already gone */
    }
  }

  /** Hand one frame to the open socket; throws when it is not open or refuses it. */
  transmit(frame: object): void {
    const socket = this.socket
    if (socket?.readyState !== SOCKET_OPEN) throw new Error('The session socket is not open')
    // Submission frames are validated, stripped of client-only fields and written in the server's format.
    socket.send(serializeSubmissionFrame(frame, this.peerWire))
  }

  /** Best effort: false when the frame did not reach an open socket. */
  send(frame: object): boolean {
    try {
      this.transmit(frame)
      return true
    } catch {
      return false
    }
  }

  /** One frame of the owned socket; any readable one proves it alive. A lost event (not a degraded receipt)
   *  leaves the session on a state the server already left: it is reported without its content and the
   *  socket is closed, so the reattach restores the session. */
  receive(raw: { toString(): string }): void {
    const outcome = readFrame<M>(raw, (msg) => {
      this.peerWire = statedSubmissionWire(msg, this.peerWire)
      this.host.dispatch(msg)
    })
    if (outcome.kind !== 'malformed') this.lastHeartbeatAt = Date.now()
    if (this.degraded.settle(outcome, this.host.label)) return
    const lost = describeLostFrame(outcome)
    const resync = this.lostFrames.shouldResync(Date.now())
    console.error(`[Bridge] ${this.host.label}: lost ${lost}${resync ? '; reattaching to restore the session' : ''}`)
    if (!resync || this.socket?.readyState !== SOCKET_OPEN) return
    const what = outcome.kind === 'failed' ? outcome.type : 'unreadable frame'
    this.socket.close(1011, `Lost server event: ${what}`.slice(0, 120))
  }

  /** Watchdog for a socket that opened but never got its session confirmed. */
  armEstablish(): void {
    this.clearEstablish()
    this.establishTimer = setTimeout(() => {
      this.establishTimer = null
      if (this.host.established()) return
      this.establishFailures += 1
      this.host.establishTimedOut?.(this.establishFailures)
      this.terminate()
    }, SESSION_ESTABLISH_TIMEOUT_MS)
  }

  clearEstablish(): void {
    if (this.establishTimer) clearTimeout(this.establishTimer)
    this.establishTimer = null
  }

  /** The server confirmed the session. */
  confirmed(): void {
    this.clearEstablish()
    this.establishFailures = 0
  }

  /** Reset the backoff once the connection has stayed up STABLE_RESET_MS. */
  armStability(): void {
    this.clearStability()
    this.stabilityTimer = setTimeout(() => {
      this.stabilityTimer = null
      this.attempt = 0
    }, STABLE_RESET_MS)
  }

  /** Schedule the next attempt with exponential backoff. */
  scheduleReconnect(): void {
    if (this.intentional || this.reconnectTimer) return
    if (this.host.holds()) return
    const delay = reconnectDelay(this.attempt)
    this.attempt++
    this.host.retrying({ delay, attempt: this.attempt, at: Date.now() + delay })
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (!this.intentional) this.host.redial()
    }, delay)
  }

  cancelReconnect(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
  }

  private closed(code: number, reason: string): void {
    this.stopHeartbeat()
    this.clearEstablish()
    // Dropped before proving stable: keep the escalating backoff.
    this.clearStability()
    this.socket = null
    this.route = null
    this.host.closed(code, reason, this.intentional)
  }

  private startHeartbeat(): void {
    this.stopHeartbeat()
    this.lastHeartbeatAt = Date.now()
    this.heartbeatTimer = setInterval(() => {
      const socket = this.socket
      if (!socket || socket.readyState !== SOCKET_OPEN) return
      this.host.tick?.()
      // Without protocol pings there is no proof of life between frames.
      if (!socket.ping) return
      if (Date.now() - this.lastHeartbeatAt > HEARTBEAT_DEAD_MS) {
        this.terminate()
        return
      }
      try {
        socket.ping()
      } catch {
        /* the close path owns the failure */
      }
    }, HEARTBEAT_INTERVAL_MS)
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    this.heartbeatTimer = null
  }

  private clearStability(): void {
    if (this.stabilityTimer) clearTimeout(this.stabilityTimer)
    this.stabilityTimer = null
  }
}
