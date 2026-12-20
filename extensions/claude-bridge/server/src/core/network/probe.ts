// A credential-free origin request with explicit transport observations; with CONNECT the proxy resolves the origin.
import { lookup } from 'node:dns/promises'
import net from 'node:net'
import tls from 'node:tls'
import { proxyTrustError } from '@kamin/bridge-contracts/tls-trust'
import { performance } from 'node:perf_hooks'
import type { NetworkEndpoint, NetworkResult, NetworkStage } from '../../shared/network-check'
import { effectiveProxy, type NetworkTransport } from './transport'
import { serviceAnswered, serviceReason, serviceResponse, type ServiceResponse } from './response'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.network.probe')
export function sanitizeNetworkError(text: string, proxy?: string): string {
  let clean = text
    .replace(/\b(?:https?|socks5h?):\/\/[^\s<>"']+/gi, (raw) => {
      try {
        const u = new URL(raw)
        return `${u.protocol}//${u.host}${u.pathname}`
      } catch {
        return '[redacted URL]'
      }
    })
    .replace(/((?:proxy-)?authorization|cookie)\s*[:=][^\r\n]*/gi, '$1=[redacted]')
    .replace(/(token|secret|password)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
    .replace(
      /("?(?:[\w-]*(?:token|secret|password|api[_-]?key)|authorization|cookie)"?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;}]+)/gi,
      '$1[redacted]',
    )
    .replace(/\bBearer\s+[^\s,;"']+/gi, 'Bearer [redacted]')
  if (proxy) {
    try {
      const p = new URL(proxy)
      for (const value of [p.username, p.password, decodeURIComponent(p.username), decodeURIComponent(p.password)]) {
        if (value) clean = clean.split(value).join('[redacted]')
      }
    } catch {
      /* Invalid configuration is reported without echoing it. */
    }
  }
  return clean.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 600)
}
function aborted(signal: AbortSignal): never {
  throw signal.reason instanceof Error ? signal.reason : new Error('Network check cancelled')
}
function waitFor<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}
function connected(socket: net.Socket, event: 'connect' | 'secureConnect'): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = () => {
      socket.off('error', fail)
      resolve()
    }
    const fail = (error: Error) => {
      socket.off(event, done)
      reject(error)
    }
    socket.once(event, done).once('error', fail)
  })
}
function responseHead(
  socket: net.Socket,
  request: string,
  onStatus: (status: number) => void,
): Promise<ServiceResponse> {
  return new Promise((resolve, reject) => {
    let data = Buffer.alloc(0)
    let answer: ServiceResponse | undefined
    let length: number | undefined
    let chunked = false
    const clean = () => {
      socket.off('data', chunk).off('error', fail).off('end', end)
    }
    const fail = (error: Error) => {
      clean()
      reject(error)
    }
    const finish = (body: Buffer) => {
      clean()
      resolve({ ...answer!, body: body.toString('utf8') })
    }
    const body = (ended = false) => {
      if (data.length > 65536) {
        fail(Object.assign(new Error('Proxy response exceeds 64 KiB'), { code: 'HTTP_BODY_LIMIT' }))
      } else if (chunked) {
        const parts: Buffer[] = []
        let offset = 0
        while (offset < data.length) {
          const line = data.indexOf('\r\n', offset)
          if (line < 0) break
          const rawSize = data.subarray(offset, line).toString('ascii').split(';')[0]!
          const size = parseInt(rawSize, 16)
          if (!/^[0-9a-f]+$/i.test(rawSize) || !Number.isSafeInteger(size)) {
            fail(Object.assign(new Error('Invalid proxy chunk size'), { code: 'HTTP_PARSE_ERROR' }))
            return
          }
          if (size === 0) {
            finish(Buffer.concat(parts))
            return
          }
          if (line + 2 + size + 2 > data.length) break
          parts.push(data.subarray(line + 2, line + 2 + size))
          offset = line + 2 + size + 2
        }
        if (ended) fail(Object.assign(new Error('Truncated proxy response'), { code: 'ECONNRESET' }))
      } else if (length !== undefined && data.length >= length) finish(data.subarray(0, length))
      else if (ended) {
        if (length === undefined) finish(data)
        else fail(Object.assign(new Error('Truncated proxy response'), { code: 'ECONNRESET' }))
      }
    }
    const end = () => {
      if (answer) body(true)
      else fail(Object.assign(new Error('Connection closed before an HTTP response'), { code: 'ECONNRESET' }))
    }
    const chunk = (part: Buffer) => {
      data = Buffer.concat([data, part])
      if (answer) {
        body()
        return
      }
      const boundary = data.indexOf('\r\n\r\n')
      if (boundary < 0 && data.length <= 32768) return
      const first = data.toString('latin1').split('\r\n', 1)[0] || ''
      const match = first.match(/^HTTP\/1\.[01] (\d{3})(?: (.*))?$/)
      if (!match || boundary < 0 || boundary > 32768) {
        fail(Object.assign(new Error('Invalid or oversized HTTP response headers'), { code: 'HTTP_PARSE_ERROR' }))
        return
      }
      // CONNECT must not consume bytes belonging to the next TLS handshake.
      const rest = data.subarray(boundary + 4)
      answer = { status: Number(match[1]), text: match[2] || '', headers: {}, body: '' }
      onStatus(answer.status)
      for (const line of data.subarray(0, boundary).toString('latin1').split('\r\n').slice(1)) {
        const colon = line.indexOf(':')
        if (colon > 0) answer.headers[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim()
      }
      if (answer.status >= 200 && answer.status < 300) {
        clean()
        if (rest.length) socket.unshift(rest)
        resolve(answer)
      } else {
        data = rest
        const rawLength = answer.headers['content-length']
        length = rawLength !== undefined && /^\d+$/.test(String(rawLength)) ? Number(rawLength) : undefined
        chunked = /\bchunked\b/i.test(String(answer.headers['transfer-encoding'] || ''))
        body()
      }
    }
    socket.on('data', chunk).once('error', fail).once('end', end)
    socket.write(request)
  })
}

export async function probeAddress(
  endpoint: NetworkEndpoint,
  transport: NetworkTransport,
  outerSignal?: AbortSignal,
  timeoutMs = 8000,
): Promise<NetworkResult> {
  const start = performance.now()
  let stage: NetworkStage = 'Configuration'
  let rawProxy: string | undefined
  const result: NetworkResult = {
    reachable: false,
    stage,
    code: null,
    error: null,
    status: null,
    elapsedMs: 0,
    checkedAt: '',
    dns: 'Not checked',
    tcp: false,
    tls: null,
    certificate: null,
  }
  const timeoutError = () => Object.assign(new Error('Address deadline exceeded'), { code: 'ETIMEDOUT' })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(timeoutError()), timeoutMs)
  const abort = () => controller.abort(outerSignal?.reason)
  outerSignal?.addEventListener('abort', abort, { once: true })
  if (outerSignal?.aborted) abort()
  try {
    const url = new URL(endpoint.url)
    if (endpoint.actor !== 'server' || endpoint.notice) throw new Error('This row is not a server target')
    if (!['https:', 'http:'].includes(url.protocol))
      throw Object.assign(new Error('Unsupported target protocol'), { code: 'EPROTONOSUPPORT' })
    rawProxy = effectiveProxy(transport, url)
    let proxy: URL | undefined
    if (rawProxy) {
      try {
        proxy = new URL(rawProxy)
      } catch {
        throw Object.assign(new Error('Invalid proxy configuration'), { code: 'EPROXYCONFIG' })
      }
      if (!['http:', 'https:'].includes(proxy.protocol))
        throw Object.assign(new Error('Unsupported proxy protocol'), { code: 'EPROTONOSUPPORT' })
    }
    const tlsOptions = transport.tlsOptions()
    const target = proxy || url
    const hostname = target.hostname.replace(/^\[|\]$/g, '')
    stage = proxy ? 'Proxy DNS' : 'DNS'
    const addresses = await waitFor(lookup(hostname, { all: true }), controller.signal)
    if (!addresses.length) throw Object.assign(new Error('DNS returned no addresses'), { code: 'ENOTFOUND' })
    result.dns = proxy ? 'Proxy resolved; origin DNS delegated to proxy' : 'Origin resolved'
    // Try every address (a dead first IPv6 must not eat the budget), never repeating after an HTTP answer.
    for (let i = 0; i < addresses.length; i++) {
      if (controller.signal.aborted) aborted(controller.signal)
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(
          Math.max(1, Math.floor((timeoutMs - (performance.now() - start)) / (addresses.length - i))),
        ),
      ])
      let activeSocket: net.Socket | undefined
      const track = <T extends net.Socket>(socket: T): T => {
        activeSocket = socket
        socket.on('error', () => {})
        return socket
      }
      const destroy = () => activeSocket?.destroy()
      signal.addEventListener('abort', destroy, { once: true })
      result.tcp = false
      result.tls = null
      result.certificate = null
      result.status = null
      try {
        stage = proxy ? 'Proxy TCP' : 'TCP'
        const resolved = addresses[i]!
        let socket: net.Socket = track(
          net.connect({
            host: resolved.address,
            family: resolved.family,
            port: Number(target.port || (target.protocol === 'https:' ? 443 : 80)),
          }),
        )
        await waitFor(connected(socket, 'connect'), signal)
        result.tcp = true
        let originVerified = false
        const secure = async (plain: net.Socket, host: string, origin: boolean): Promise<tls.TLSSocket> => {
          stage = origin ? 'TLS' : 'Proxy TLS'
          const next = track(
            tls.connect({
              ...tlsOptions,
              socket: plain,
              servername: net.isIP(host) ? undefined : host,
              rejectUnauthorized: false,
              ALPNProtocols: ['http/1.1'],
            }),
          )
          await waitFor(connected(next, 'secureConnect'), signal)
          const cert = next.getPeerCertificate()
          const identity = cert?.raw
            ? tls.checkServerIdentity(host, cert)
            : new Error('Peer did not provide a certificate')
          const authorization = next.authorizationError
          const error = identity || (authorization ? new Error(String(authorization)) : null)
          if (origin) {
            result.certificate = {
              subject: String(cert.subject?.CN || ''),
              issuer: String(cert.issuer?.CN || ''),
              validFrom: cert.valid_from || '',
              validTo: cert.valid_to || '',
              fingerprint: cert.fingerprint256 || '',
              authorized: !error,
              error: error ? sanitizeNetworkError(error.message, rawProxy) : null,
            }
            result.tls = !error || tlsOptions.rejectUnauthorized === false
            originVerified = !error
          }
          if (error && tlsOptions.rejectUnauthorized !== false)
            throw Object.assign(error, {
              code: (identity as NodeJS.ErrnoException)?.code || String(authorization || 'CERT_INVALID'),
            })
          return next
        }
        if (proxy?.protocol === 'https:') socket = await secure(socket, hostname, false)
        if (proxy) {
          stage = 'Proxy CONNECT'
          const authority = `${url.hostname}:${url.port || (url.protocol === 'https:' ? '443' : '80')}`
          const auth =
            proxy.username || proxy.password
              ? `Proxy-Authorization: Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}\r\n`
              : ''
          const answer = await waitFor(
            responseHead(
              socket,
              `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\nAccept-Encoding: identity\r\n${auth}\r\n`,
              (status) => {
                if (status < 200 || status >= 300) result.status = status
              },
            ),
            signal,
          )
          if (answer.status < 200 || answer.status >= 300) {
            result.status = answer.status
            throw Object.assign(
              new Error(
                `Proxy CONNECT returned ${answer.status} ${answer.text}${serviceReason(answer) ? ` · ${serviceReason(answer)}` : ''}`,
              ),
              {
                code: String(answer.status),
              },
            )
          }
        }
        if (url.protocol === 'https:') socket = await secure(socket, url.hostname.replace(/^\[|\]$/g, ''), true)
        stage = 'HTTP'
        const answer = await waitFor(
          serviceResponse(socket, url, endpoint, (status) => {
            result.status = status
          }),
          signal,
        )
        result.status = answer.status
        if (!serviceAnswered(endpoint, answer))
          throw Object.assign(
            new Error(
              `Unexpected service response: HTTP ${answer.status} ${answer.text}${serviceReason(answer) ? ` · ${serviceReason(answer)}` : ''}`,
            ),
            {
              code: endpoint.expectedStatuses.includes(answer.status)
                ? 'HTTP_SERVICE_MISMATCH'
                : 'HTTP_UNEXPECTED_STATUS',
            },
          )
        result.reachable = true
        // A generic body cannot name the service, but a certificate verified for this host can.
        result.serviceConfirmed = !endpoint.genericResponse || originVerified
        result.code = null
        result.error = null
        break
      } catch (error) {
        const cause = signal.aborted ? (controller.signal.aborted ? controller.signal.reason : timeoutError()) : error
        result.code = (cause as NodeJS.ErrnoException)?.code || 'NETWORK_ERROR'
        result.error = sanitizeNetworkError((cause as Error)?.message || 'Network check failed', rawProxy)
        if (result.status !== null) break
      } finally {
        signal.removeEventListener('abort', destroy)
        destroy()
      }
    }
  } catch (error) {
    const cause = error as NodeJS.ErrnoException
    result.code = cause?.code || 'NETWORK_ERROR'
    result.error = sanitizeNetworkError(cause?.message || 'Network check failed', rawProxy)
  } finally {
    clearTimeout(timer)
    outerSignal?.removeEventListener('abort', abort)
    result.stage = stage
    result.error = proxyTrustError(result) ?? result.error
    result.elapsedMs = Math.round(performance.now() - start)
    result.checkedAt = new Date().toISOString()
  }
  return result
}
