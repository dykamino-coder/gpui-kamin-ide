// One request of the CLI: re-issued through undici.fetch, its answer piped back.
import type * as http from 'node:http'
import { fetch as undiciFetch } from 'undici'
import { warnLog } from '../logging'
import { describeFetchError } from './fetch-error'
import { ANTHROPIC_HOST, isMessagesPost, isTokenCount, type MitmExchange } from './mitm-exchange'
import { isSideRequest, LiveView, requestClass, requestingAgent } from './mitm-live-view'
import type { NativeMitmOptions } from './mitm-options'
import { deliverPlain, logMissingStream } from './mitm-plain-response'
import { readRequestBody } from './mitm-request-body'
import { SseDelivery } from './mitm-sse-delivery'
import { acquirePool, retirePoolOnReset } from './upstream-pool'

type Upstream = Awaited<ReturnType<typeof undiciFetch>>

// Per-hop headers that mustn't be forwarded.
const REQUEST_HOP = new Set([
  'host',
  'connection',
  'keep-alive',
  'proxy-authorization',
  'proxy-connection',
  'transfer-encoding',
  'upgrade',
  'content-length',
])
// Besides the per-hop ones: undici already decoded the body, so the original
// content-encoding would make the CLI decompress plain text (ZlibError), and
// content-length no longer matches; Node's http server chunks instead.
const RESPONSE_HOP = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive'])

export async function handleRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  opts: NativeMitmOptions,
  active: Set<AbortController>,
): Promise<void> {
  const abort = trackRequest(res, active)
  const host = (req.headers.host || ANTHROPIC_HOST).split(':')[0]!
  const agent = requestingAgent(req)
  const side = isSideRequest(req)
  const bind = isMessagesPost(req) && !isTokenCount(req) && !agent ? opts.onMessagesRequest?.(side) : undefined
  let answer = typeof bind === 'function' ? undefined : bind
  const inspect =
    typeof bind === 'function'
      ? (last: unknown) => {
          answer = bind(last)
        }
      : undefined
  const body = await readRequestBody(req, opts.ptySessionId, inspect)
  const pool = await acquirePool(opts.upstreamProxyUrl)
  // The CLI hung up while a connection was being chosen: nothing to send.
  if (res.destroyed) return

  let upstream: Upstream
  try {
    upstream = await undiciFetch(`https://${host}${req.url ?? '/'}`, {
      method: req.method,
      headers: requestHeaders(req, host),
      body: body.upstream,
      dispatcher: pool.dispatcher,
      duplex: 'half',
      signal: abort.signal,
      redirect: opts.redirect ?? 'follow',
    })
  } catch (err) {
    const { generation } = pool
    warnLog('[mitm] upstream fetch error', { session: opts.ptySessionId, generation, error: describeFetchError(err) })
    retirePoolOnReset(err, pool)
    throw err
  }
  answerHead(res, upstream, opts)
  if (!upstream.body) {
    res.end()
    return
  }

  const exchange: MitmExchange = { req, res, opts, abort, pool }
  const contentType = upstream.headers.get('content-type') || ''
  const isSse = contentType.includes('text/event-stream')
  if (!isSse || !isMessagesPost(req)) {
    if (!isSse) logMissingStream(exchange, upstream.status, contentType)
    deliverPlain(exchange, upstream.body)
    return
  }
  const compacting = requestClass(req) === 'compaction' || body.compacts() || !!opts.compaction?.()?.covers(agent)
  const view = new LiveView(
    answer && !compacting ? { ...opts, ...answer } : opts,
    agent,
    compacting,
    body.rules,
    side && !answer?.asked,
  )
  new SseDelivery(exchange, upstream.body, view)
}

/** Aborts the upstream request when the CLI hangs up: destroying the Node
 *  Readable alone does NOT reliably cancel undici's socket (it can stay pinned
 *  in the pool on a silent mid-stream stall). `active` lets interrupt() (user
 *  Stop) reach it. Called before the first await of a request: a client that
 *  leaves, or a Stop that arrives, while the body is read or a connection is
 *  chosen must find the request here, and a 'close' emitted before the listener
 *  exists would never be seen. After a normal completion the fetch is done and
 *  the abort does nothing. */
function trackRequest(res: http.ServerResponse, active: Set<AbortController>): AbortController {
  const abort = new AbortController()
  active.add(abort)
  res.on('close', () => {
    active.delete(abort)
    abort.abort()
  })
  return abort
}

function requestHeaders(req: http.IncomingMessage, host: string): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined || REQUEST_HOP.has(name.toLowerCase())) continue
    headers[name] = Array.isArray(value) ? value.join(', ') : value
  }
  // Anthropic requires the right Host header.
  headers['host'] = host
  return headers
}

function answerHead(res: http.ServerResponse, upstream: Upstream, opts: NativeMitmOptions): void {
  res.statusCode = upstream.status
  for (const [name, value] of upstream.headers.entries())
    if (!RESPONSE_HOP.has(name.toLowerCase())) res.setHeader(name, value)

  // Surface rate-limit (429) / overload (5xx) to the client. The CLI retries
  // these itself, so without a signal the chat just stalls silently — the only
  // hint is the raw terminal. `retry-after` is seconds per HTTP spec.
  if (!opts.onStatus || (upstream.status !== 429 && upstream.status < 500)) return
  const retryAfter = upstream.headers.get('retry-after')
  const seconds = retryAfter != null ? Number(retryAfter) : NaN
  opts.onStatus({ code: upstream.status, ...(Number.isFinite(seconds) ? { retryAfterMs: seconds * 1000 } : {}) })
}
