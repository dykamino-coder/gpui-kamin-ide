// A scripted session socket: records frames, and plays the server's side.
import type { SessionSocket, SocketFactory, SocketListener } from '../index.js'

export class FakeSocket implements SessionSocket {
  readyState = 0
  readonly sent: Record<string, unknown>[] = []
  closed: { code?: number; reason?: string } | null = null
  pings = 0
  /** Present only for a transport with protocol pings (the `ws` package). */
  ping?: () => void

  constructor(
    readonly url: string,
    private readonly listener: SocketListener,
    withPing: boolean,
  ) {
    if (withPing)
      this.ping = () => {
        this.pings += 1
      }
  }

  send(data: string): void {
    if (this.readyState !== 1) throw new Error('not open')
    this.sent.push(JSON.parse(data) as Record<string, unknown>)
  }
  close(code?: number, reason?: string): void {
    if (this.readyState === 3) return
    this.readyState = 3
    this.closed = { code, reason }
    this.listener.close(code ?? 1005, reason ?? '')
  }
  terminate(): void {
    if (this.readyState === 3) return
    this.readyState = 3
    this.closed = { code: 1006 }
    this.listener.close(1006, '')
  }
  /** Server side. */
  open(): void {
    this.readyState = 1
    this.listener.open()
  }
  frame(frame: Record<string, unknown>): void {
    this.listener.message(JSON.stringify(frame))
  }
  raw(text: string): void {
    this.listener.message(text)
  }
  pong(): void {
    this.listener.alive()
  }
  /** The server closed the socket. */
  drop(code = 1006, reason = ''): void {
    this.readyState = 3
    this.listener.close(code, reason)
  }
  /** The last frame of `type`. */
  last(type: string): Record<string, unknown> | undefined {
    return [...this.sent].reverse().find((frame) => frame.type === type)
  }
}

export function fakeSockets(options: { ping?: boolean } = {}) {
  const sockets: FakeSocket[] = []
  const factory: SocketFactory<FakeSocket> = (url, listener) => {
    const socket = new FakeSocket(url, listener, options.ping ?? false)
    sockets.push(socket)
    return socket
  }
  return { sockets, factory, latest: () => sockets.at(-1)! }
}
