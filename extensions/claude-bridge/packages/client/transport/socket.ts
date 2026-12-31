// The transport contract of a Bridge session: the few socket members the client
// core uses, so the same core runs over Node `ws`, the browser WebSocket or a
// test double. Values of readyState are the WHATWG ones (Node `ws` uses them too).

export const SOCKET_CONNECTING = 0
export const SOCKET_OPEN = 1

export interface SessionSocket {
  readonly readyState: number
  /** Bytes accepted by send() and not yet written; absent when the transport cannot tell. */
  readonly bufferedAmount?: number
  send(text: string): void
  close(code?: number, reason?: string): void
  /** Drop the connection without the closing handshake (a half-open link never answers it). */
  terminate?(): void
  /** Protocol ping. Only a transport that also reports pings and pongs through
   *  `SocketListener.alive` has it; the link uses it only against a server that
   *  does not answer the application ping. */
  ping?(): void
  /** Stop reporting events (the socket may still be closing): a socket that
   *  outlives its owner retains nothing of it. */
  release?(): void
}

/** What a transport reports. Only the socket the link currently owns is heard. */
export interface SocketListener {
  open(): void
  /** One text frame. */
  message(raw: { toString(): string }): void
  /** A protocol ping or pong arrived. */
  alive(): void
  close(code: number, reason: string): void
  error(error: unknown): void
  /** A frame that is not text; without this member it is dropped. */
  unreadable?(): void
}

/** Opens one socket to `url` and reports its events to `listener`. May throw
 *  synchronously (invalid address); the link then schedules a retry. */
export type SocketFactory<S extends SessionSocket = SessionSocket> = (url: string, listener: SocketListener) => S

// A platform socket declares its own, richer event types. Use method variance
// for these callbacks so the adapter can register handlers without DOM types.
type SocketHandler<T> = { handle(event: T): void }['handle']

/** The WHATWG WebSocket members the adapter needs (browsers, Node >= 22, Deno, Bun). */
export interface WebSocketLike {
  readonly readyState: number
  readonly bufferedAmount: number
  binaryType?: string
  send(data: string): void
  close(code?: number, reason?: string): void
  onopen: SocketHandler<unknown> | null
  onmessage: SocketHandler<{ data: unknown }> | null
  onclose: SocketHandler<{ code: number; reason: string }> | null
  onerror: SocketHandler<unknown> | null
}

export type WebSocketConstructor = new (url: string) => WebSocketLike

/** A browser WebSocket may only be closed with 1000 or 3000-4999 by the page. */
function closeCode(code: number | undefined): number | undefined {
  if (code === undefined || code === 1000 || (code >= 3000 && code <= 4999)) return code
  return 1000
}

function text(data: unknown): string | null {
  if (typeof data === 'string') return data
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data)
  if (ArrayBuffer.isView(data))
    return new TextDecoder().decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
  return null
}

/** Sockets from the standard WebSocket (the global one unless `Ctor` is given).
 *  It cannot see protocol pings; the link's application ping (`session:ping`)
 *  proves it alive or dead instead. */
export function webSocketFactory(Ctor?: WebSocketConstructor): SocketFactory {
  return webSocketPort((url) => {
    const Impl = Ctor ?? (globalThis as { WebSocket?: WebSocketConstructor }).WebSocket
    if (!Impl) throw new Error('No WebSocket implementation: pass one to webSocketFactory()')
    return new Impl(url)
  })
}

/** The same adapter over sockets `create` makes (a test double, a wrapped socket). */
export function webSocketPort(create: (url: string) => WebSocketLike): SocketFactory {
  return (url, listener) => {
    const ws = create(url)
    if ('binaryType' in ws) ws.binaryType = 'arraybuffer'
    ws.onopen = () => listener.open()
    ws.onmessage = (event) => {
      const frame = text(event.data)
      if (frame !== null) listener.message(frame)
      else listener.unreadable?.()
    }
    ws.onclose = (event) => listener.close(event.code, event.reason)
    ws.onerror = (event) => listener.error(event)
    return {
      release() {
        ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null
      },
      get readyState() {
        return ws.readyState
      },
      get bufferedAmount() {
        return ws.bufferedAmount
      },
      send: (frame) => ws.send(frame),
      close(code, reason) {
        try {
          ws.close(closeCode(code), reason)
        } catch {
          ws.close()
        }
      },
      // A dead link never answers the closing handshake, and the standard
      // WebSocket would report the close only when it gives up on it: report
      // the loss now and stop hearing the socket.
      terminate() {
        if (ws.readyState === 3) return
        try {
          ws.close()
        } catch {
          /* already closing */
        }
        ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null
        listener.close(1006, '')
      },
    }
  }
}
