import { get as httpGet } from 'node:http'
import { get as httpsGet } from 'node:https'
import WebSocket from 'ws'
import type { SocketFactory } from '@kamin/bridge-client'
import { ElicitationRelays, type RelayAnswer, type RelayQuestion } from '@kamin/bridge-client/host'

export type { RelayAnswer, RelayQuestion }

// The tab's socket also carries its MCP question relay (@kamin/bridge-client/host).
const relays = new ElicitationRelays()

function head(raw: WebSocket.RawData): string {
  const first = Array.isArray(raw) ? raw[0] : raw
  if (!first) return ''
  const bytes = first instanceof ArrayBuffer ? Buffer.from(first) : first
  return bytes.subarray(0, 80).toString('latin1')
}

/** Watches a tab's new session socket for the relay's frames. */
export function relayQuestions(socket: WebSocket, tabId: string): void {
  const relay = relays.attach(
    { open: () => socket.readyState === WebSocket.OPEN, closed: () => socket.readyState === WebSocket.CLOSED, send: (text) => socket.send(text) },
    tabId,
  )
  socket.on('message', (raw: WebSocket.RawData) =>
    relay.frame(head(raw), () => (Array.isArray(raw) ? Buffer.concat(raw).toString() : raw.toString())),
  )
  socket.once('close', () => relay.closed())
}
export const attachElicitationRelay = relayQuestions

/** Sends the question to the tab's server, or undefined when it cannot take it. */
export function relayToTab(tabId: string, question: RelayQuestion, signal: AbortSignal): Promise<RelayAnswer> | undefined {
  return relays.relay(tabId, question, signal)
}

/** Node transport of the session link: `ws` with protocol pings (the link's
 *  liveness watchdog runs on them). Upgrade work may be slow, so a relay that
 *  accepts TCP but cannot carry responses is detected by an independent HTTP
 *  probe, regardless of the URL's hostname. */
export const sessionSocket: SocketFactory<WebSocket> = (url, listener) => {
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
  const probe = (probeUrl.protocol === 'https:' ? httpsGet : httpGet)(probeUrl, response => {
    response.resume()
    clearTimeout(deadline)
  })
  // A loaded server can take five seconds even to answer this probe.
  const deadline = setTimeout(() => {
    probe.destroy()
    if (socket.readyState === WebSocket.CONNECTING) socket.terminate()
  }, 6000)
  deadline.unref()
  probe.on('error', () => {}) // The WebSocket owns transport error reporting.
  const cleanup = () => { clearTimeout(deadline); probe.destroy() }
  socket.once('open', cleanup)
  socket.once('error', cleanup)
  socket.once('close', cleanup)
  return socket
}
