// HTTP operations of a Bridge server for any client: the origin of a session
// URL, a route pinned to that origin, a bounded body, a deadline joined with
// the caller's signal, and the token on the routes that need it. The transport
// is the runtime's fetch or one the host passes (a proxy, a test). The request
// itself is ./http-client.ts; this adds the server's named routes.
import { routeTarget, type HttpRouteName, type RouteParams, type RouteQuery } from './http-routes.js'
import { HttpClient, HttpError, type HttpAnswer } from './http-client.js'
import type { HttpForm, HttpInit, HttpResponse, Signal } from './http-wire.js'

export { bridgeHttpBase, deadline, responseText, runtimeFetch, withSyncAuthorization, type HttpBody, type HttpFetch, type HttpForm, type HttpInit, type HttpRequest, type HttpResponse } from './http-wire.js'
export { HttpClient, HttpError, type BridgeHttpOptions, type HttpAnswer, type HttpFailure } from './http-client.js'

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
export class BridgeHttp extends HttpClient {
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
}
