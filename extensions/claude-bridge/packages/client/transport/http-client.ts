// The one HTTP client of every Bridge client: a request pinned to its origin,
// bounded by a deadline and a size, read as JSON or text, refused when the two
// sides do not speak one HTTP wire. It knows no routes; ./http.ts names the
// Bridge server's, and a page that calls only the workspace host's few routes
// (the browser client) uses this class alone.
import { WIRE, WIRE_HEADER, readWireAnswer, readWireRefusal } from './wire-versions.js'
import { TOO_LARGE, boundedBy, deadline, responseText, runtimeFetch, withSyncAuthorization, type HttpFetch, type HttpInit, type HttpRequest, type HttpResponse, type Signal } from './http-wire.js'

export interface BridgeHttpOptions {
  /** Every route must stay on the origin (no redirects, no absolute paths). */
  pinned?: boolean
  /** Bodies read by request() and serverFetch() are refused past this size. */
  maxBytes?: number
  fetch?: HttpFetch
  /** Opt in to streamed string uploads on runtimes accepting async iterables (Node). */
  encodeUpload?: (text: string) => Uint8Array
  /** The bearer token of every route the call does not authorize itself (a signed-in dashboard). */
  bearer?: () => string | null | undefined
  /** The deadline of a call that names none (default 8 s). */
  timeoutMs?: number
  /** Every request carries the page's cookies and skips the HTTP cache (the browser workspace host). */
  session?: boolean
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

/** Requests to the HTTP API at `origin`; `token` authenticates the sync routes. */
export class HttpClient {
  private readonly base: URL
  private readonly fetch: HttpFetch

  constructor(origin: string, private readonly token?: string, private readonly options: BridgeHttpOptions = {}) {
    this.base = new URL(origin)
    if (!['http:', 'https:'].includes(this.base.protocol) || this.base.username || this.base.password) throw new Error('Invalid Bridge HTTP origin')
    this.fetch = options.fetch ?? runtimeFetch(options.encodeUpload)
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
      }, limit.progress)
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
