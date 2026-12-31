// Liveness of one socket (HEARTBEAT_* in policy.ts). Any readable frame proves
// it alive. A quiet socket is asked with an application ping, which every
// transport carries, browsers included. Only against a peer that never answers
// that ping does it fall back to protocol pings, where the transport has them.
// A peer that leaves a question open is silent: the person hears of it at once,
// and the socket stays, for the network may come back. One silent past `deadMs`
// is dead.
import { HEARTBEAT_ANSWER_MS, HEARTBEAT_DEAD_MS, HEARTBEAT_INTERVAL_MS, HEARTBEAT_QUIET_MS } from './policy.js'
import { SOCKET_OPEN, type SessionSocket } from './socket.js'

export interface LinkLiveness {
  intervalMs: number
  deadMs: number
}

export interface LivenessWatch {
  socket(): SessionSocket | null
  /** Sends the application ping, best effort. */
  ping(): void
  /** Every period while the socket is open (the owner's periodic work). */
  tick?(): void
  /** The peer did not answer in time (true), or is heard again (false). */
  silent?(silent: boolean): void
  /** The socket is dead: drop it. */
  dead(): void
}

export class Liveness {
  /** Last proof of life: a readable frame, a pong, a protocol ping or pong. */
  lastHeardAt = 0
  private watch: LivenessWatch | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  /** The question after a stream stopped. */
  private next: ReturnType<typeof setTimeout> | null = null
  /** The open question. */
  private question: ReturnType<typeof setTimeout> | null = null
  private isSilent = false
  /** What is heard now is only the answer to a question. */
  private answer = false
  /** The peer of this socket answers the application ping: it sent a pong. */
  private answersPing = false

  constructor(private readonly timing: LinkLiveness = { intervalMs: HEARTBEAT_INTERVAL_MS, deadMs: HEARTBEAT_DEAD_MS }) {}

  /** A socket opened: watch it, and ask once whether its peer answers pings. */
  start(watch: LivenessWatch): void {
    this.stop()
    this.watch = watch
    this.answersPing = false
    this.lastHeardAt = Date.now()
    this.timer = setInterval(() => this.check(watch), this.timing.intervalMs)
    watch.ping()
  }

  stop(): void {
    this.watch = null
    if (this.timer) clearInterval(this.timer)
    if (this.next) clearTimeout(this.next)
    if (this.question) clearTimeout(this.question)
    this.timer = this.next = this.question = null
    this.isSilent = this.answer = false
  }

  /** The frame about to be reported by heard() is the pong this watch asked for. */
  pong(): void {
    this.answersPing = this.answer = true
  }

  heard(): void {
    this.lastHeardAt = Date.now()
    const answer = this.answer
    this.answer = false
    if (!this.watch) return
    if (this.question) clearTimeout(this.question)
    this.question = null
    if (this.isSilent) {
      this.isSilent = false
      this.watch.silent?.(false)
    }
    if (!answer) this.follow(HEARTBEAT_QUIET_MS)
  }

  /** A protocol ping or pong: proof of life, but no part of a stream. */
  alive(): void {
    this.answer = true
    this.heard()
  }

  /** Something was sent that the person waits for. */
  sent(): void {
    const quiet = Date.now() - this.lastHeardAt
    if (quiet >= HEARTBEAT_QUIET_MS) this.ask()
    // Just heard: that proves nothing about what is sent now.
    else this.follow(HEARTBEAT_QUIET_MS - quiet)
  }

  /** Ask now, unless a question is open. */
  ask(): void {
    const { watch } = this
    const socket = watch?.socket()
    if (!watch || !socket || socket.readyState !== SOCKET_OPEN || this.question) return
    // No way to ask (an old peer and a transport without protocol pings):
    // silence proves nothing.
    if (!this.answersPing && !socket.ping) return
    this.wait(watch, socket)
    if (this.answersPing) watch.ping()
    else
      try {
        socket.ping!()
      } catch {
        /* the close path owns the failure */
      }
  }

  /** A stream that stops, or a message without a reply, is asked about soon. */
  private follow(delay: number): void {
    this.next ??= setTimeout(() => {
      this.next = null
      const quiet = Date.now() - this.lastHeardAt
      if (quiet < HEARTBEAT_QUIET_MS) this.follow(HEARTBEAT_QUIET_MS - quiet)
      else this.ask()
    }, delay)
  }

  private wait(watch: LivenessWatch, socket: SessionSocket): void {
    const due = Date.now() + HEARTBEAT_ANSWER_MS
    const buffered = socket.bufferedAmount ?? 0
    this.question = setTimeout(() => {
      this.question = null
      // This side slept and has not read the answer yet, or the question still
      // stands behind a large message that is going out.
      const slept = Date.now() - due > HEARTBEAT_ANSWER_MS / 2
      if (slept || (socket.bufferedAmount ?? 0) < buffered) return this.wait(watch, socket)
      if (this.isSilent) return
      this.isSilent = true
      watch.silent?.(true)
    }, HEARTBEAT_ANSWER_MS)
  }

  private check(watch: LivenessWatch): void {
    const socket = watch.socket()
    if (!socket || socket.readyState !== SOCKET_OPEN) return
    watch.tick?.()
    if (!this.answersPing && !socket.ping) return
    const quiet = Date.now() - this.lastHeardAt
    if (quiet > this.timing.deadMs) {
      watch.dead()
      return
    }
    // A busy stream proves the link alive; only a quiet one is asked.
    if (quiet >= this.timing.intervalMs / 2) this.ask()
  }
}
