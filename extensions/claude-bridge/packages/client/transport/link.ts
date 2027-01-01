// SessionLink owns the socket of one Bridge session: opening it, the liveness
// and establish watchdogs, the stability-gated backoff and the reconnect timer.
// What a state means for the user (refusals, identity, views) stays with the
// owner, which the link calls through LinkHost.
import type { SubmissionWireVersion } from '@kamin/bridge-submissions'
import { DegradedFrames, describeLostFrame, LostFrames, readFrame, statedSubmissionWire, writeFrame, type OutgoingFrame, type ServerFrame } from './frames.js'
import type { LinkHost } from './link-host.js'
import { Liveness, type LinkLiveness } from './liveness.js'
import { PING_FRAME, PONG_TYPE, SESSION_ESTABLISH_TIMEOUT_MS, UNREACHED_MAX_MS } from './policy.js'
import { ReconnectSchedule } from './schedule.js'
import { SOCKET_CONNECTING, SOCKET_OPEN, type SessionSocket, type SocketFactory, type SocketListener } from './socket.js'

export class SessionLink<S extends SessionSocket = SessionSocket, M extends { type: string } = ServerFrame> {
  /** The socket this link owns; null between connections. */
  socket: S | null = null
  /** Set by an intentional disconnect, cleared by the next connect. */
  intentional = false
  /** Consecutive sessions not confirmed in time. */
  establishFailures = 0
  establishTimer: ReturnType<typeof setTimeout> | null = null
  /** The shared reconnect policy (backoff, stability reset). */
  readonly retry = new ReconnectSchedule()
  /** Liveness of the owned socket (application ping, protocol ping fallback). */
  private readonly liveness: Liveness
  /** Events of the owned socket go to `to`; a released socket is no longer heard. */
  private route: { to: SocketListener | null } | null = null
  private readonly lostFrames = new LostFrames()
  readonly degraded = new DegradedFrames()
  private peerWire: SubmissionWireVersion = 1 // the server's submission format, stated at each session start
  /** Whether the last attempt opened a connection: a server that then closes it is given a longer rest. */
  private reached = false
  /** Each connect and halt starts a new attempt; an older one stops at its next step. */
  private attempts = 0

  constructor(
    private readonly factory: SocketFactory<S>,
    private readonly host: LinkHost<S, M>,
    /** Liveness probe period and the silence that means dead (see HEARTBEAT_*). */
    timing?: LinkLiveness,
  ) {
    this.liveness = new Liveness(timing)
  }

  /** Last proof of life of the owned socket. */
  get lastHeartbeatAt(): number {
    return this.liveness.lastHeardAt
  }
  set lastHeartbeatAt(at: number) {
    this.liveness.lastHeardAt = at
  }

  get open(): boolean {
    return this.socket?.readyState === SOCKET_OPEN
  }
  /** Reconnect attempts since the connection last proved stable. */
  get attempt(): number {
    return this.retry.attempt
  }
  set attempt(value: number) {
    this.retry.attempt = value
  }
  get reconnectTimer(): ReturnType<typeof setTimeout> | null {
    return this.retry.timer
  }

  /** Open a socket to `url`. The owner has torn down the previous one. The
   *  owner's callbacks run synchronously and may stop the link (halt) or start
   *  another attempt: after each one this attempt goes on only if it is still
   *  the current one, so no socket opens, no session starts and no timer is
   *  armed for an attempt the owner left. */
  connect(url: string): void {
    this.cancelReconnect()
    this.intentional = false
    this.reached = false
    const attempt = ++this.attempts
    const current = () => attempt === this.attempts && !this.intentional
    this.host.connecting()
    if (!current()) return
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
      if (!current()) return
      this.host.unreachable(error)
      this.scheduleReconnect()
      return
    }
    if (!current()) {
      // The factory ran user code that left this attempt: the socket is stale.
      socket.release?.()
      socket.close()
      return
    }
    this.socket = socket
    this.route = route
    route.to = {
      open: () => {
        this.reached = true
        this.host.opened(socket)
        // The owner may have closed or replaced the link from its open handler.
        if (this.socket !== socket || !current()) return
        // After the start frame: the first probe asks whether the server answers pings.
        this.liveness.start({
          socket: () => this.socket,
          ping: () => void this.send(PING_FRAME),
          tick: () => this.host.tick?.(),
          silent: (silent) => this.host.silent?.(silent),
          dead: () => this.terminate(),
        })
      },
      message: (raw) => this.receive(raw),
      alive: () => this.liveness.alive(),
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

  /** Stop hearing and watching the owned socket; the caller gets it, still open. */
  release(): S | null {
    const socket = this.socket
    this.liveness.stop()
    this.clearEstablish()
    this.adopt(null)
    return socket
  }

  /** Intentional stop: no retry, no watchdog. The socket itself is closed by teardown(). */
  halt(): void {
    this.intentional = true
    this.attempts += 1 // a connect in progress is no longer current
    this.cancelReconnect()
    this.liveness.stop()
    this.clearEstablish()
    this.retry.clearStability()
  }

  /** Release the socket and close it if it is still open or opening. */
  teardown(code?: number): void {
    const socket = this.release()
    socket?.release?.()
    if (socket && (socket.readyState === SOCKET_OPEN || socket.readyState === SOCKET_CONNECTING)) socket.close(code)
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
  transmit(frame: OutgoingFrame): void {
    const socket = this.socket
    if (socket?.readyState !== SOCKET_OPEN) throw new Error('The session socket is not open')
    // Submission frames are validated, stripped of client-only fields and written in the server's format.
    writeFrame(socket, frame, this.peerWire)
    if (frame !== PING_FRAME) this.liveness.sent()
  }

  /** Best effort: false when the frame did not reach an open socket. */
  send(frame: OutgoingFrame): boolean {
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
    const outcome = readFrame<M>(raw, (msg) => this.deliver(msg))
    if (outcome.kind !== 'malformed') this.liveness.heard()
    if (this.degraded.settle(outcome, this.host.label)) return
    const lost = describeLostFrame(outcome)
    const resync = this.lostFrames.shouldResync(Date.now())
    console.error(`[Bridge] ${this.host.label}: lost ${lost}${resync ? '; reattaching to restore the session' : ''}`)
    if (!resync || this.socket?.readyState !== SOCKET_OPEN) return
    const what = outcome.kind === 'failed' ? outcome.type : 'unreadable frame'
    this.socket.close(1011, `Lost server event: ${what}`.slice(0, 120))
  }

  /** A pong is the link's own business; everything else goes to the owner. */
  private deliver(msg: M): void {
    if (msg.type === PONG_TYPE) return this.liveness.pong()
    this.peerWire = statedSubmissionWire(msg, this.peerWire)
    this.host.dispatch(msg)
  }

  /** Watchdog for a socket that opened but never got its session confirmed. */
  armEstablish(): void {
    this.clearEstablish()
    if (this.intentional || !this.socket) return // stopped: nothing to establish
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
    this.retry.armStability()
  }

  /** The session ended before the connection proved stable: the pause keeps growing. */
  clearStability(): void {
    this.retry.clearStability()
  }

  /** Schedule the next attempt with the shared backoff. */
  scheduleReconnect(): void {
    if (this.intentional || this.retry.timer) return
    if (this.host.holds()) return
    this.retry.schedule(
      () => {
        if (!this.intentional) this.host.redial()
      },
      (plan) => this.host.retrying(plan),
      this.reached ? undefined : UNREACHED_MAX_MS,
    )
  }

  cancelReconnect(): void {
    this.retry.cancel()
  }

  private closed(code: number, reason: string): void {
    this.release()?.release?.()
    // Dropped before proving stable: keep the escalating backoff.
    this.retry.clearStability()
    this.host.closed(code, reason, this.intentional)
  }
}
