// Streamable HTTP session state of one server: the session the server assigned
// at initialize (Mcp-Session-Id, since 2025-03-26) and the negotiated revision
// every later request names (MCP-Protocol-Version, since 2025-06-18). The
// stateless revision has no session: its headers come from stateless.ts.
// https://modelcontextprotocol.io/specification/2025-11-25/basic/transports#session-management
import { setTimeout as delay } from 'node:timers/promises'
import { MCP_HTTP_VERSION_HEADER_SINCE, mcpRevisionAtLeast } from '@kamin/bridge-contracts/mcp-revisions'
import type { McpServerState } from './context'
import type { SseCursor } from './sse-events'
import { isStateless, statelessHeaders, type McpBody, type McpReply } from './stateless'

export class HttpStatusError extends Error {
  constructor(readonly status: number, detail: string) { super(`HTTP ${status}: ${detail}`) }
}

/** A failed HTTP answer. A stateless server sends its JSON-RPC error with 400:
 *  that error is the answer; anything else is an HttpStatusError. */
export async function httpFailure(state: McpServerState, res: Response): Promise<McpReply> {
  const text = await res.text()
  if (res.status === 400 && isStateless(state)) {
    try {
      const parsed = JSON.parse(text)
      if (typeof parsed?.error?.code === 'number') return { error: parsed.error }
    } catch { /* not JSON-RPC */ }
  }
  if (res.status === 421 && /invalid host header/i.test(text)) {
    throw new HttpStatusError(421, 'Invalid Host header. Check the connector URL and the allowed hosts on the MCP service or reverse proxy.')
  }
  throw new HttpStatusError(res.status, text)
}

/** How many times one request's event stream is resumed after the server closed it. */
export const MAX_STREAM_RESUMES = 20

/** Headers of a request after initialize, or of a stateless request. */
export function httpSessionHeaders(state: McpServerState, body: McpBody): Record<string, string> {
  if (isStateless(state)) return statelessHeaders(state, body)
  if (body.method === 'initialize') return {}
  return {
    ...(state.httpSessionId ? { 'Mcp-Session-Id': state.httpSessionId } : {}),
    ...(state.protocolVersion && mcpRevisionAtLeast(state.protocolVersion, MCP_HTTP_VERSION_HEADER_SINCE)
      ? { 'MCP-Protocol-Version': state.protocolVersion }
      : {}),
  }
}

/** Keeps the session an initialize answer assigned (a new initialize starts a
 *  new one), and the latest request headers that may end it. */
export function noteHttpSession(
  state: McpServerState,
  method: string,
  response: { headers: { get(name: string): string | null } },
  headers: Record<string, string>,
): void {
  if (method === 'initialize') {
    const session = response.headers.get('mcp-session-id')
    // Visible ASCII only (0x21-0x7E), as the specification requires of the server.
    state.httpSessionId = session && /^[\x21-\x7e]{1,256}$/.test(session) ? session : undefined
  }
  if (state.httpSessionId) state.httpSessionHeaders = headers
}

/** The client no longer needs the session: DELETE it (a server may answer 405
 *  when it does not let clients end sessions). Never waits on the answer. */
export function endHttpSession(state: McpServerState): void {
  const session = state.httpSessionId
  const headers = { ...state.httpSessionHeaders, ...httpSessionHeaders(state, { method: 'DELETE' }) }
  state.httpSessionId = undefined
  state.httpSessionHeaders = undefined
  if (state.config.type !== 'http' || !state.config.url || !session) return
  void fetch(state.config.url, { method: 'DELETE', headers: { ...headers, 'Mcp-Session-Id': session }, signal: AbortSignal.timeout(5000) })
    .then((res) => res.body?.cancel())
    .catch(() => {})
}

/** A 404 on a request carrying a session: the server ended it; the client must initialize again. */
export function httpSessionExpired(state: McpServerState, method: string, status: number): boolean {
  return status === 404 && method !== 'initialize' && !!state.httpSessionId
}
/** The server closed a request's event stream before its reply (2025-11-25 lets it,
 *  after an event with an id): wait the `retry` it asked for, then GET the
 *  stream again from the last event id. */
export async function resumeHttpStream(
  url: string,
  headers: Record<string, string>,
  cursor: SseCursor,
  signal: AbortSignal,
  dispatcher: unknown,
): Promise<Response> {
  try {
    await delay(cursor.retryMs ?? 1000, undefined, { signal })
  } catch (error) {
    signal.throwIfAborted()
    throw error
  }
  signal.throwIfAborted()
  const res = await fetch(url, {
    method: 'GET',
    headers: { ...headers, Accept: 'text/event-stream', 'Last-Event-ID': cursor.id! },
    signal,
    ...(dispatcher ? { dispatcher } : {}),
  } as RequestInit)
  if (!res.ok || !(res.headers.get('content-type') ?? '').includes('text/event-stream')) {
    void res.body?.cancel().catch(() => {})
    throw new Error(`MCP event stream could not be resumed: HTTP ${res.status}`)
  }
  return res
}
