// WebSocket (HTTP/1.1 Upgrade) forwarding for the local intercepting proxy.
// Codex sends its Responses turns as `GET /backend-api/codex/responses` with
// `Upgrade: websocket`; the request handler re-issues requests with fetch, which
// cannot carry an upgrade, so upgrades take this byte tunnel instead. Upstream
// TLS follows Bridge's one outbound policy (corporate CA, verification opt-in)
// and goes through the configured upstream proxy unless NO_PROXY names the host.
import type http from 'node:http'
import net from 'node:net'
import tls from 'node:tls'
import { Buffer } from 'node:buffer'
import type { Duplex } from 'node:stream'
import { getSetting } from '../config/settings'
import { bypassProxy } from '../network/transport'
import { outboundTlsOptions } from './outbound-tls'
import { warnLog } from '../logging'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.proxy.upgrade-forward')

const HOP = new Set(['proxy-authorization', 'proxy-connection', 'keep-alive', 'transfer-encoding'])
const CONNECT_TIMEOUT_MS = 15_000

export interface UpgradePolicy {
  /** Upstream proxy URL, or undefined to connect directly. */
  proxyUrl?: string
  noProxy?: string
  tls?: tls.ConnectionOptions
}

export function bridgeUpgradePolicy(proxyUrl: string | undefined): UpgradePolicy {
  return {
    proxyUrl,
    noProxy: getSetting('noProxy') || process.env.NO_PROXY || process.env.no_proxy || '',
    tls: outboundTlsOptions(getSetting('caCert')),
  }
}

/** Opens a TCP path to host:port, through the proxy's CONNECT when one applies. */
async function openPath(host: string, port: number, policy: UpgradePolicy): Promise<net.Socket> {
  const proxy = policy.proxyUrl && !bypassProxy(new URL(`https://${host}:${port}/`), policy.noProxy ?? '')
  if (!proxy) return connected(net.connect(port, host))
  const p = new URL(policy.proxyUrl!)
  const proxyPort = Number(p.port) || (p.protocol === 'https:' ? 443 : 80)
  const raw =
    p.protocol === 'https:'
      ? tls.connect({ ...policy.tls, host: p.hostname, port: proxyPort, servername: p.hostname })
      : net.connect(proxyPort, p.hostname)
  const sock = await connected(raw, p.protocol === 'https:' ? 'secureConnect' : 'connect')
  const auth = p.username
    ? `Proxy-Authorization: Basic ${Buffer.from(`${decodeURIComponent(p.username)}:${decodeURIComponent(p.password)}`).toString('base64')}\r\n`
    : ''
  sock.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n${auth}\r\n`)
  const head = await readHead(sock)
  const status = /^HTTP\/1\.[01] (\d{3})/.exec(head.text)?.[1]
  if (status !== '200') {
    sock.destroy()
    throw new Error(`Upstream proxy refused CONNECT ${host}:${port}: ${head.text.split('\r\n', 1)[0]}`)
  }
  if (head.rest.length) sock.unshift(head.rest)
  return sock
}

function connected(sock: net.Socket, event = 'connect'): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => sock.destroy(new Error('Upstream connect timed out')), CONNECT_TIMEOUT_MS)
    sock.once(event, () => {
      clearTimeout(timer)
      sock.off('error', reject)
      resolve(sock)
    })
    sock.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
  })
}

function readHead(sock: net.Socket): Promise<{ text: string; rest: Buffer }> {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0)
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      const end = buffer.indexOf('\r\n\r\n')
      if (end < 0) {
        if (buffer.length > 16 * 1024) done(new Error('Upstream proxy answer too large'))
        return
      }
      done(undefined, { text: buffer.subarray(0, end).toString('latin1'), rest: buffer.subarray(end + 4) })
    }
    const onEnd = () => done(new Error('Upstream proxy closed during CONNECT'))
    const done = (error?: Error, value?: { text: string; rest: Buffer }) => {
      sock.off('data', onData).off('error', done).off('end', onEnd)
      if (error) reject(error)
      else resolve(value!)
    }
    sock.on('data', onData).once('error', done).once('end', onEnd)
  })
}

/** Replays the client's upgrade request upstream and splices the two sockets. */
export async function forwardUpgrade(
  req: http.IncomingMessage,
  client: Duplex,
  head: Buffer,
  policy: UpgradePolicy,
): Promise<void> {
  client.on('error', () => {})
  const [host, portText] = (req.headers.host ?? '').split(':')
  const port = Number(portText) || 443
  try {
    if (!host) throw new Error('Upgrade request without Host')
    const path = await openPath(host, port, policy)
    const upstream = await connected(
      tls.connect({ ...policy.tls, socket: path, servername: host, ALPNProtocols: ['http/1.1'] }),
      'secureConnect',
    )
    const lines = [`${req.method} ${req.url} HTTP/1.1`]
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      if (!HOP.has(req.rawHeaders[i]!.toLowerCase())) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`)
    }
    upstream.write(lines.join('\r\n') + '\r\n\r\n')
    if (head.length) upstream.write(head)
    upstream.on('error', () => client.destroy())
    client.on('error', () => upstream.destroy())
    upstream.pipe(client).pipe(upstream)
  } catch (error) {
    warnLog('[mitm] upgrade forwarding failed', { host, error: String(error) })
    const detail = String((error as Error).message ?? error).replace(/[\r\n]+/g, ' ')
    client.end(
      `HTTP/1.1 502 Bad Gateway\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\nBridge upstream error: ${detail}`,
    )
  }
}
