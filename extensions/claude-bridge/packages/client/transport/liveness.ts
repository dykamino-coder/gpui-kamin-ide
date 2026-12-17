import type { ClientMessage } from '@kamin/bridge-contracts/client-frames'
// Liveness of one session socket (HEARTBEAT_* in policy.ts). Any readable
// frame proves it alive. A quiet socket is probed with an application ping,
// which every transport carries, browsers included. Only against a server that
// never answers that probe does it fall back to protocol pings, where the
// transport has them. A socket silent past `deadMs` is dead.
import { HEARTBEAT_DEAD_MS, HEARTBEAT_INTERVAL_MS, PING_FRAME, PONG_TYPE } from './policy.js'
import { SOCKET_OPEN, type SessionSocket } from './socket.js'

export interface LinkLiveness {
  intervalMs: number
  deadMs: number
}

export interface LivenessWatch {
  socket(): SessionSocket | null
  /** Best-effort frame on the socket. */
  send(frame: ClientMessage): boolean
  /** Every period while the socket is open (the owner's periodic work). */
  tick?(): void
  /** The socket is dead: drop it. */
  dead(): void
}

export class Liveness {
  /** Last proof of life: a readable frame, a pong, a protocol ping or pong. */
  lastHeardAt = 0
  private timer: ReturnType<typeof setInterval> | null = null
  /** The server of this socket answers `session:ping`: it sent a pong. */
  private answersPing = false

  constructor(private readonly timing: LinkLiveness = { intervalMs: HEARTBEAT_INTERVAL_MS, deadMs: HEARTBEAT_DEAD_MS }) {}

  /** A socket opened: watch it, and ask once whether its server answers pings. */
  start(watch: LivenessWatch): void {
    this.stop()
    this.answersPing = false
    this.heard()
    this.timer = setInterval(() => this.check(watch), this.timing.intervalMs)
    watch.send(PING_FRAME)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  heard(): void {
    this.lastHeardAt = Date.now()
  }

  /** True when `type` is the pong this watch asked for (not the owner's business). */
  pong(type: string): boolean {
    if (type !== PONG_TYPE) return false
    this.answersPing = true
    return true
  }

  private check(watch: LivenessWatch): void {
    const socket = watch.socket()
    if (!socket || socket.readyState !== SOCKET_OPEN) return
    watch.tick?.()
    // No way to ask (an old server and a transport without protocol pings):
    // silence proves nothing.
    if (!this.answersPing && !socket.ping) return
    const quiet = Date.now() - this.lastHeardAt
    if (quiet > this.timing.deadMs) {
      watch.dead()
      return
    }
    // A busy stream proves the link alive; only a quiet one is asked.
    if (quiet < this.timing.intervalMs / 2) return
    if (this.answersPing) watch.send(PING_FRAME)
    else
      try {
        socket.ping!()
      } catch {
        /* the close path owns the failure */
      }
  }
}
