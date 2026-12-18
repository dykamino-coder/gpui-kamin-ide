// HTTP operations of a Bridge server for any client: the origin of a session
// URL, a route pinned to that origin, a bounded body, a deadline joined with
// the caller's signal, and the token on the routes that need it. The transport
// is the runtime's fetch or one the host passes (a proxy, a test).
import { routeTarget, type HttpRouteName, type RouteParams, type RouteQuery } from './http-routes.js'
import { WIRE, WIRE_HEADER, readWireAnswer, readWireRefusal } from './wire-versions.js'

type Signal = AbortController['signal']

export interface HttpBody {
  getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> }
}
/** The part of a fetch Response this library reads. */
export interface HttpResponse {
  ok: boolean
  status: number
  headers: { get(name: string): string | null }
  body: HttpBody | null
  text(): Promise<string>
}
/** A multipart body (a page's FormData); the runtime sets its content type. */
export interface HttpForm {
  append(name: string, value: unknown, fileName?: string): void
}
export interface HttpRequest {
  method?: string
  headers?: Record<string, string>
  body?: string
  signal?: Signal
  redirect?: 'error' | 'manual'
  /** A page's cookie session (the browser workspace host). */
  credentials?: 'same-origin'
  cache?: 'no-store'
}
export type HttpFetch = (url: string, init: HttpRequest) => Promise<HttpResponse>
/** A request this client sends: a multipart form reaches only a fetch that takes one (the runtime's). */
export type HttpInit = Omit<HttpRequest, 'body'> & { body?: string | HttpForm }

/** The runtime's fetch (every Node 18+, browser, Deno and Bun has one). */
export function runtimeFetch(): HttpFetch {
  return (url, init) => {
    const fetch = (globalThis as { fetch?: HttpFetch }).fetch
    if (!fetch) return Promise.reject(new Error('This runtime has no fetch; pass one'))
    return fetch(url, init)
  }
}

/** The HTTP origin of a socket URL: http(s) for ws(s), without its /ws path,
 *  localhost as 127.0.0.1 (the address the session socket uses). */
export function bridgeHttpBase(serverUrl: string): string {
  return serverUrl
    .trim()
    .replace(/^ws/i, 'http')
    .replace(/\/+$/, '')
    .replace(/\/ws(?:\/[a-z]+)?$/, '')
    .replace(/\/\/localhost(?=[:/]|$)/i, '//127.0.0.1')
}

/** A deadline of `ms` joined with every given signal (the request's own and
 *  the caller's); it bounds the body read too. `timedOut` tells a late answer
 *  from a cancel; `clear` ends it: the timer and every listener go. It ends by
 *  itself when it fires. The timer never keeps a process alive. */
export function deadline(ms: number, ...signals: Array<Signal | undefined>): { signal: Signal; timedOut(): boolean; clear(): void } {
  const controller = new AbortController()
  const sources = signals.filter((signal): signal is Signal => signal !== undefined)
  let expired = false
  const clear = () => {
    clearTimeout(timer)
    for (const signal of sources) signal.removeEventListener('abort', abort)
  }
  const abort = () => {
    clear()
    controller.abort()
  }
  const timer = setTimeout(() => {
    expired = true
    abort()
  }, ms)
  ;(timer as { unref?: () => void }).unref?.()
  if (sources.some((signal) => signal.aborted)) abort()
  else for (const signal of sources) signal.addEventListener('abort', abort, { once: true })
  return { signal: controller.signal, timedOut: () => expired, clear }
}

/** `response` whose deadline ends with its body: at its end, an error, a
 *  cancel, or once text() is read. Until then the deadline bounds the read. */
function boundedBy(response: HttpResponse, limit: { clear(): void }): HttpResponse {
  const body = response.body
  if (!body) {
    limit.clear()
    return response
  }
  return {
    ok: response.ok,
    status: response.status,
    headers: response.headers,
    body: {
      getReader: () => {
        const reader = body.getReader()
        return {
          read: async () => {
            try {
              const next = await reader.read()
              if (next.done) limit.clear()
              return next
            } catch (error) {
              limit.clear()
              throw error
            }
          },
          cancel: async () => {
            limit.clear()
            await reader.cancel()
          },
        }
      },
    },
    text: async () => {
      try {
        return await response.text()
      } finally {
        limit.clear()
      }
    },
  }
}

const TOO_LARGE = 'Bridge response exceeds the browser limit'

/** The body as text, refused past `maxBytes` decoded bytes (compressed and chunked bodies too). */
export async function responseText(response: HttpResponse, maxBytes?: number): Promise<string> {
  if (!maxBytes || !response.body) return response.text()
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let size = 0
  try {
    for (;;) {
      const next = await reader.read()
      if (next.done || !next.value) return text + decoder.decode()
      size += next.value.byteLength
      if (size > maxBytes) throw new Error(TOO_LARGE)
      text += decoder.decode(next.value, { stream: true })
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

/** Sync routes always authenticate with the token the client host owns. */
export function withSyncAuthorization(path: string, init: HttpRequest | undefined, token: string | undefined): HttpRequest | undefined
export function withSyncAuthorization(path: string, init: HttpInit | undefined, token: string | undefined): HttpInit | undefined
export function withSyncAuthorization(path: string, init: HttpInit | undefined, token: string | undefined): HttpInit | undefined {
  if (!path.startsWith('/api/sync/') || !token) return init
  return { ...init, headers: { ...(init?.headers ?? {}), Authorization: `Bearer ${token}` } }
}

export interface BridgeHttpOptions {
  /** Every route must stay on the origin (no redirects, no absolute paths). */
  pinned?: boolean
  /** Bodies read by request() and serverFetch() are refused past this size. */
  maxBytes?: number
  fetch?: HttpFetch
  /** The bearer token of every route the call does not authorize itself (a signed-in dashboard). */
  bearer?: () => string | null | undefined
  /** The deadline of a call that names none (default 8 s). */
  timeoutMs?: number
  /** Every request carries the page's cookies and skips the HTTP cache (the browser workspace host). */
  session?: boolean
}

/** One call of a declared route: its `:name` params, query, JSON or multipart
 *  body, extra headers, deadline (default 8 s) and the caller's signal. */
export type RouteCall<N extends HttpRouteName> = ([RouteParams<N>] extends [never]
  ? { params?: undefined }
  : { params: { readonly [K in RouteParams<N>]: string } }) & {
  query?: RouteQuery
  json?: unknown
  /** A body already encoded as JSON (a budgeted upload). */
  body?: string
  form?: HttpForm
  headers?: Record<string, string>
  /** `manual`: a redirect is an answer (its 3xx status), not followed. */
  redirect?: 'manual'
  timeoutMs?: number
  signal?: Signal
}
/** The arguments after a route's name: its call, required when the route has params. */
export type RouteArgs<N extends HttpRouteName> = [RouteParams<N>] extends [never] ? [call?: RouteCall<N>] : [call: RouteCall<N>]

/** The identity of a token the server knows. */
export interface TokenOwner {
  id: string
}

export interface HttpAnswer {
  ok: boolean
  status: number
  data: unknown
  error?: string
}

/** Why a request failed: the server answered with an error `status`, the
 *  answer is not what the route promises (`invalid-answer`), its body is over
 *  `maxBytes` (`too-large`), the deadline passed (`timeout`), a signal
 *  cancelled it (`aborted`), or the network failed (`transport`). */
/** `wire`: the server and this client do not speak one HTTP wire; the error's
 *  body is the WireRefusal and its message says which side to update. */
export type HttpFailure = 'status' | 'invalid-answer' | 'too-large' | 'timeout' | 'aborted' | 'transport' | 'wire'

export class HttpError extends Error {
  override readonly name = 'HttpError'
  constructor(
    readonly reason: HttpFailure,
    message: string,
    /** The HTTP status (0: no answer). */
    readonly status = 0,
    /** The answer's body as read (JSON or text), when there was one. */
    readonly body: unknown = null,
    options?: { cause?: unknown },
  ) {
    super(message, options)
  }
}

/** An API token of the server (`POST /api/dashboard/tokens`). `token` and
 *  `name` are always there; `id` and `createdAt` when the server sends them. */
export interface BridgeToken {
  name: string
  token: string
  id?: string
  createdAt?: string
}

/** The server's version answer: `/api/bridge-version`, or the legacy `/health`
 *  (which carries only `version`). */
export interface ServerVersion {
  version: string
  installerAvailable?: boolean
  installerName?: string | null
  feedUrl?: string
}

const isText = (value: unknown): value is string => typeof value === 'string'

/** The token in a create answer; an answer that leaves out the name keeps the one asked for. */
function bridgeToken(data: unknown, asked: string): BridgeToken | null {
  const token = data as Partial<BridgeToken> | null
  if (!token || (token.name !== undefined && !isText(token.name)) || !isText(token.token) || !token.token) return null
  return {
    name: token.name ?? asked,
    token: token.token,
    ...(isText(token.id) ? { id: token.id } : {}),
    ...(isText(token.createdAt) ? { createdAt: token.createdAt } : {}),
  }
}

function serverVersionOf(data: unknown): ServerVersion | null {
  const answer = data as Partial<ServerVersion> | null
  if (!answer || !isText(answer.version) || !answer.version) return null
  return {
    version: answer.version,
    ...(typeof answer.installerAvailable === 'boolean' ? { installerAvailable: answer.installerAvailable } : {}),
    ...(isText(answer.installerName) || answer.installerName === null ? { installerName: answer.installerName } : {}),
    ...(isText(answer.feedUrl) ? { feedUrl: answer.feedUrl } : {}),
  }
}

/** The server's own words for an error answer, else its status. */
function errorText(answer: HttpAnswer): string {
  const said = (answer.data as { error?: unknown } | null)?.error
  return isText(said) && said ? said : `HTTP ${answer.status}`
}

/** The Bridge server's HTTP API at `origin`; `token` authenticates the sync routes. */
export class BridgeHttp {
  private readonly base: URL
  private readonly fetch: HttpFetch

  constructor(origin: string, private readonly token?: string, private readonly options: BridgeHttpOptions = {}) {
    this.base = new URL(origin)
    if (!['http:', 'https:'].includes(this.base.protocol) || this.base.username || this.base.password) throw new Error('Invalid Bridge HTTP origin')
    this.fetch = options.fetch ?? runtimeFetch()
  }

  /** The absolute URL of `route`. */
  target(route: string): string {
    const pinned = this.options.pinned
    if (pinned && (!route.startsWith('/') || route.startsWith('//') || route.includes('\\'))) throw new Error('Expected a relative Bridge API path')
    const url = new URL(`${this.base.href.replace(/\/$/, '')}${route}`)
    if (pinned && url.origin !== this.base.origin) throw new Error('Bridge HTTP origin is pinned')
    return url.href
  }

  /** The response of `route`; `timeoutMs`, the request's own signal and the
   *  caller's `signal` bound it until its body is read, and every listener
   *  and timer goes when the body ends, fails or is cancelled. The request's
   *  `redirect` is kept; a pinned origin always refuses redirects. */
  async fetchResponse(route: string, init?: HttpInit, timeoutMs = this.options.timeoutMs ?? 8000, signal?: Signal): Promise<HttpResponse> {
    const authenticated = withSyncAuthorization(route, init, this.token)
    // A string body is JSON unless the caller says otherwise; a form sets its own type.
    const bearer = this.options.bearer?.()
    const headers = {
      // Every request names this client's HTTP wire; the server echoes the agreed one.
      [WIRE_HEADER]: String(WIRE.http),
      ...(typeof authenticated?.body === 'string' ? { 'Content-Type': 'application/json' } : {}),
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      ...(authenticated?.headers ?? {}),
    }
    const redirect = this.options.pinned ? 'error' : authenticated?.redirect
    const limit = deadline(timeoutMs, authenticated?.signal, signal)
    try {
      const response = await this.fetch(this.target(route), <HttpRequest>{
        method: authenticated?.method ?? 'GET',
        ...(authenticated?.body !== undefined ? { body: authenticated.body } : {}),
        ...(Object.keys(headers).length ? { headers } : {}),
        signal: limit.signal,
        ...(redirect ? { redirect } : {}),
        ...(this.options.session ? { credentials: 'same-origin', cache: 'no-store' } : {}),
      })
      // A server without the header (1.0.182, the workspace host) speaks wire 1;
      // a host's own fetch may answer without headers at all.
      const echoed = response.headers?.get?.(WIRE_HEADER) ?? null
      const wire = echoed === null ? null : readWireAnswer('http', echoed)
      if (wire && !wire.ok) {
        void response.body?.getReader().cancel().catch(() => {})
        throw new HttpError('wire', wire.refusal.message, response.status, wire.refusal)
      }
      return boundedBy(response, limit)
    } catch (error) {
      limit.clear()
      throw error
    }
  }

  /** The request of a declared route (./http-routes.ts). */
  private routeRequest<N extends HttpRouteName>(name: N, call: RouteCall<N>): { path: string; init: HttpInit } {
    const { method, path } = routeTarget(name, ...([call.params, call.query] as never))
    const body = call.form ?? call.body ?? (call.json === undefined ? undefined : JSON.stringify(call.json))
    return {
      path,
      init: {
        method,
        ...(body !== undefined ? { body } : {}),
        ...(call.headers ? { headers: call.headers } : {}),
        ...(call.redirect ? { redirect: call.redirect } : {}),
      },
    }
  }

  /** A declared route read whole, as request() reads one. */
  call<N extends HttpRouteName>(name: N, ...[call]: RouteArgs<N>): Promise<HttpAnswer> {
    const { path, init } = this.routeRequest(name, (call ?? {}) as RouteCall<N>)
    return this.request(path, init, call?.signal, call?.timeoutMs)
  }

  /** A declared route's response, for a caller that reads its headers or streams its body. */
  callResponse<N extends HttpRouteName>(name: N, ...[call]: RouteArgs<N>): Promise<HttpResponse> {
    const { path, init } = this.routeRequest(name, (call ?? {}) as RouteCall<N>)
    return this.fetchResponse(path, init, call?.timeoutMs, call?.signal)
  }

  /** `route` read whole: its JSON, or its text when it is not JSON. An error
   *  status is an answer, not a failure; a failure to get one throws an
   *  HttpError (`timeout`, `aborted`, `too-large` or `transport`). */
  async request(route: string, init?: HttpInit, signal?: Signal, timeoutMs?: number): Promise<HttpAnswer> {
    let response: HttpResponse
    let text: string
    try {
      response = await this.fetchResponse(route, init, timeoutMs, signal)
      text = await responseText(response, this.options.maxBytes)
    } catch (error) {
      if (error instanceof HttpError) throw error
      const message = error instanceof Error ? error.message : String(error)
      const reason: HttpFailure =
        signal?.aborted || init?.signal?.aborted
          ? 'aborted'
          : (error as { name?: unknown })?.name === 'AbortError'
            ? 'timeout'
            : message === TOO_LARGE
              ? 'too-large'
              : 'transport'
      throw new HttpError(reason, message, 0, null, { cause: error })
    }
    let data: unknown = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = text
    }
    // The server refused this client's HTTP wire: not an answer about the route.
    const refused = response.ok ? null : readWireRefusal((data as { wireRefused?: unknown } | null)?.wireRefused)
    if (refused) throw new HttpError('wire', refused.message, response.status, refused)
    return { ok: response.ok, status: response.status, data }
  }

  /** A token named `name` (the existing one when the name is taken). Throws an
   *  HttpError: `status` with the server's error text and body, `invalid-answer`
   *  when the answer is not a token, or why no answer came. */
  async createToken(name: string, signal?: Signal): Promise<BridgeToken> {
    const result = await this.call('tokens.create', { json: { name }, ...(signal ? { signal } : {}) })
    if (!result.ok) throw new HttpError('status', errorText(result), result.status, result.data)
    const token = bridgeToken(result.data, name)
    if (!token) throw new HttpError('invalid-answer', 'The server did not answer with a token', result.status, result.data)
    return token
  }

  /** Whose token `token` is: its id, or null when the server refuses it (a
   *  redirect or a 4xx: revoked, unknown, sign-in off). Throws an HttpError when
   *  no answer came or the server failed (5xx): that is not a refusal. */
  async resolveToken(token: string, signal?: Signal): Promise<TokenOwner | null> {
    const result = await this.call('tokens.resolve', { json: { token }, redirect: 'manual', ...(signal ? { signal } : {}) })
    if (result.status >= 300 && result.status < 500) return null
    if (!result.ok) throw new HttpError('status', errorText(result), result.status, result.data)
    const id = (result.data as { id?: unknown } | null)?.id
    return typeof id === 'string' && id ? { id } : null
  }

  /** The server's version, or null when neither route answers with one (the
   *  legacy /health is asked second; a cancel ends the search). */
  async serverVersion(signal?: Signal): Promise<ServerVersion | null> {
    for (const route of ['server.version', 'server.health'] as const) {
      if (signal?.aborted) return null
      try {
        const result = await this.call(route, signal ? { signal } : {})
        const version = result.ok ? serverVersionOf(result.data) : null
        if (version) return version
      } catch {
        /* try the legacy health endpoint */
      }
    }
    return null
  }

  /** request() that never throws: a transport failure is `status: 0` with its reason. */
  async serverFetch(route: string, init?: HttpRequest, signal?: Signal): Promise<HttpAnswer> {
    try {
      return await this.request(route, init, signal)
    } catch (error) {
      const reason = this.options.pinned ? 'Bridge server request failed' : error instanceof Error ? error.message : String(error)
      return { ok: false, status: 0, data: null, error: reason }
    }
  }
}
