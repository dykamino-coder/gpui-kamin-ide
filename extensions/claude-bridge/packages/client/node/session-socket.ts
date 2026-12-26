// The Node transport of a session link: the `ws` package's WebSocket, passed
// in by the host (this library does not depend on it), with protocol pings
// that the link's liveness watchdog runs on. Upgrade work may be slow, so a
// relay that accepts TCP but cannot carry responses is detected by an
// independent HTTP probe of /health, whatever the URL's hostname.
import { get as httpGet } from 'node:http'
import { get as httpsGet } from 'node:https'
import type { SocketFactory } from '../transport/socket.js'
import type { ElicitationRelays } from '../host/elicitation-relay.js'

type RawData = Buffer | ArrayBuffer | Buffer[]

/** The part of a `ws` WebSocket this transport uses. */
export interface NodeWebSocket {
  readonly readyState: number
  send(data: string): void
  close(code?: number, reason?: string): void
  terminate(): void
  ping(): void
  on(event: 'open', listener: () => void): this
  on(event: 'message', listener: (raw: RawData) => void): this
  on(event: 'pong' | 'ping', listener: () => void): this
  on(event: 'close', listener: (code: number, reason: Buffer) => void): this
  on(event: 'error', listener: (error: Error) => void): this
  once(event: 'open' | 'close', listener: () => void): this
  once(event: 'error', listener: (error: Error) => void): this
}

/** The `ws` package's WebSocket class (`import WebSocket from 'ws'`). */
export interface NodeWebSocketConstructor<W extends NodeWebSocket = NodeWebSocket> {
  new (url: string, options: { handshakeTimeout: number }): W
  readonly CONNECTING: number
  readonly OPEN: number
  readonly CLOSED: number
}

/** How long the /health probe may take; a loaded server can take five seconds. */
export const SESSION_PROBE_MS = 6000

export function nodeSocketFactory<W extends NodeWebSocket>(WebSocket: NodeWebSocketConstructor<W>): SocketFactory<W> {
  return (url, listener) => {
    const socket = new WebSocket(url, { handshakeTimeout: 20_000 })
    socket.on('open', () => listener.open())
    socket.on('message', (raw) => listener.message(raw))
    socket.on('pong', () => listener.alive())
    socket.on('ping', () => listener.alive())
    socket.on('close', (code, reason) => listener.close(code, reason?.toString() || ''))
    socket.on('error', (error) => listener.error(error))
    const probeUrl = new URL(url)
    probeUrl.protocol = probeUrl.protocol === 'wss:' ? 'https:' : 'http:'
    probeUrl.pathname = '/health'
    probeUrl.search = ''
    const probe = (probeUrl.protocol === 'https:' ? httpsGet : httpGet)(probeUrl, (response) => {
      response.resume()
      clearTimeout(deadline)
    })
    const deadline = setTimeout(() => {
      probe.destroy()
      if (socket.readyState === WebSocket.CONNECTING) socket.terminate()
    }, SESSION_PROBE_MS)
    deadline.unref()
    probe.on('error', () => {}) // The WebSocket owns transport error reporting.
    const cleanup = () => {
      clearTimeout(deadline)
      probe.destroy()
    }
    socket.once('open', cleanup)
    socket.once('error', cleanup)
    socket.once('close', cleanup)
    return socket
  }
}

function head(raw: RawData): string {
  const first = Array.isArray(raw) ? raw[0] : raw
  if (!first) return ''
  const bytes = first instanceof ArrayBuffer ? Buffer.from(first) : first
  return bytes.subarray(0, 80).toString('latin1')
}

/** The socket also carries a tab's MCP question relay: watch it for the relay's frames. */
export function relayQuestions<W extends NodeWebSocket>(relays: ElicitationRelays, WebSocket: NodeWebSocketConstructor<W>, socket: W, tabId: string): void {
  const relay = relays.attach(
    { open: () => socket.readyState === WebSocket.OPEN, closed: () => socket.readyState === WebSocket.CLOSED, send: (text) => socket.send(text) },
    tabId,
  )
  socket.on('message', (raw) => relay.frame(head(raw), () => (Array.isArray(raw) ? Buffer.concat(raw).toString() : raw.toString())))
  socket.once('close', () => relay.closed())
}
