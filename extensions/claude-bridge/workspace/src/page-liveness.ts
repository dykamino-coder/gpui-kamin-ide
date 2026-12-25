// Whether a page still answers, and why its connection ended.
import { WebSocket } from 'ws'

/** A page that was closed or reloaded, or a server that stops. */
const EXPECTED = new Set([1000, 1001, 1005])

export class PageLiveness {
  private readonly answered = new WeakSet<WebSocket>()
  private readonly silent = new WeakSet<WebSocket>()

  watch(socket: WebSocket): void {
    this.answered.add(socket)
    socket.on('pong', () => { this.answered.add(socket) })
    socket.once('close', (code, reason) => {
      if (EXPECTED.has(code)) return
      const why = this.silent.has(socket) ? 'no answer to the last ping' : reason.toString() || 'the connection broke'
      console.warn(`[workspace] page connection closed: ${code}, ${why}`)
    })
  }

  /** Called at an interval: ends a connection that left the last ping unanswered. */
  check(socket: WebSocket): void {
    if (!this.answered.delete(socket)) {
      this.silent.add(socket)
      socket.terminate()
    } else if (socket.readyState === WebSocket.OPEN) socket.ping()
  }
}