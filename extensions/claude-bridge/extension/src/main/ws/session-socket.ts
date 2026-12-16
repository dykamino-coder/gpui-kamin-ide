import { get as httpGet } from 'node:http'
import { get as httpsGet } from 'node:https'
import WebSocket from 'ws'
import type { SocketFactory } from '@kamin/bridge-client'
// The tab's socket also carries its MCP question relay (elicitation-relay.ts).
export { attachElicitationRelay as relayQuestions } from './elicitation-relay'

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
