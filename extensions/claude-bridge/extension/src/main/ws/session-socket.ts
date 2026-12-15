import { get as httpGet } from 'node:http'
import { get as httpsGet } from 'node:https'
import WebSocket from 'ws'
import { attachElicitationRelay } from './elicitation-relay'

/** Upgrade work may be slow. Probe HTTP independently to detect a relay that
 * accepts TCP but cannot carry responses, regardless of the URL's hostname.
 * The tab's socket also carries its MCP question relay (elicitation-relay.ts). */
export function sessionSocket(url: string, tabId?: string): WebSocket {
  const socket = new WebSocket(url, { handshakeTimeout: 20_000 })
  if (tabId) attachElicitationRelay(socket, tabId)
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
