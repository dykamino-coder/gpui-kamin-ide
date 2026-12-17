// HTTP operations of a Bridge server for any client: the origin of a session
// URL, a route pinned to that origin, a bounded body, a deadline joined with
// the caller's signal, and the token on the routes that need it. The transport
// is the runtime's fetch or one the host passes (a proxy, a test).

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
export interface HttpRequest {
  method?: string
  headers?: Record<string, string>
  body?: string
  signal?: Signal
  redirect?: 'error'
}
export type HttpFetch = (url: string, init: HttpRequest) => Promise<HttpResponse>

/** The runtime's fetch (every Node 18+, browser, Deno and Bun has one). */
export function runtimeFetch(): HttpFetch {
  return (url, init) => {
    const fetch = (globalThis as { fetch?: HttpFetch }).fetch
    if (!fetch) return Promise.reject(new Error('This runtime has no fetch; pass one'))
    return fetch(url, init)
  }
}

/** The HTTP origin of a session URL: http(s) for ws(s), without /ws/session,
 *  localhost as 127.0.0.1 (the address the session socket uses). */
export function bridgeHttpBase(serverUrl: string): string {
  return serverUrl
    .trim()
    .replace(/^ws/i, 'http')
    .replace(/\/+$/, '')
    .replace(/\/ws\/session$/, '')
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
      if (size > maxBytes) throw new Error('Bridge response exceeds the browser limit')
      text += decoder.decode(next.value, { stream: true })
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

/** Sync routes always authenticate with the token the client host owns. */
export function withSyncAuthorization(path: string, init: HttpRequest | undefined, token: string | undefined): HttpRequest | undefined {
  if (!path.startsWith('/api/sync/') || !token) return init
  return { ...init, headers: { ...(init?.headers ?? {}), Authorization: `Bearer ${token}` } }
}

export interface BridgeHttpOptions {
  /** Every route must stay on the origin (no redirects, no absolute paths). */
  pinned?: boolean
  /** Bodies read by request() and serverFetch() are refused past this size. */
  maxBytes?: number
  fetch?: HttpFetch
}

export interface HttpAnswer {
  ok: boolean
  status: number
  data: unknown
  error?: string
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
  async fetchResponse(route: string, init?: HttpRequest, timeoutMs = 8000, signal?: Signal): Promise<HttpResponse> {
    const authenticated = withSyncAuthorization(route, init, this.token)
    const headers = authenticated?.headers ?? (authenticated?.body ? { 'Content-Type': 'application/json' } : undefined)
    const redirect = this.options.pinned ? 'error' : authenticated?.redirect
    const limit = deadline(timeoutMs, authenticated?.signal, signal)
    try {
      const response = await this.fetch(this.target(route), {
        method: authenticated?.method ?? 'GET',
        ...(authenticated?.body !== undefined ? { body: authenticated.body } : {}),
        ...(headers ? { headers } : {}),
        signal: limit.signal,
        ...(redirect ? { redirect } : {}),
      })
      return boundedBy(response, limit)
    } catch (error) {
      limit.clear()
      throw error
    }
  }

  /** `route` read whole: its JSON, or its text when it is not JSON. Throws on transport failure. */
  async request(route: string, init?: HttpRequest, signal?: Signal): Promise<HttpAnswer> {
    const response = await this.fetchResponse(route, init, undefined, signal)
    const text = await responseText(response, this.options.maxBytes)
    let data: unknown = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = text
    }
    return { ok: response.ok, status: response.status, data }
  }

  async createToken(name: string, signal?: Signal): Promise<unknown> {
    const result = await this.request('/api/dashboard/tokens', { method: 'POST', body: JSON.stringify({ name }) }, signal)
    if (!result.ok) throw new Error(`HTTP ${result.status}`)
    return result.data
  }

  /** The server's version answer, or null (the legacy /health is asked second). */
  async serverVersion(signal?: Signal): Promise<unknown> {
    for (const route of ['/api/bridge-version', '/health']) {
      if (signal?.aborted) return null
      try {
        const result = await this.request(route, undefined, signal)
        if (result.ok) return result.data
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
