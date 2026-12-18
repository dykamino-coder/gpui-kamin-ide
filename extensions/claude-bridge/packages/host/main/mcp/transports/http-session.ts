// Streamable HTTP session state of one server: the session the server assigned
// at initialize (Mcp-Session-Id, since 2025-03-26) and the negotiated revision
// every later request names (MCP-Protocol-Version, since 2025-06-18).
// https://modelcontextprotocol.io/specification/2025-11-25/basic/transports#session-management
import { MCP_HTTP_VERSION_HEADER_SINCE, mcpRevisionAtLeast } from '@kamin/bridge-contracts/mcp-revisions'
import type { McpServerState } from './context'
import type { SseCursor } from './sse-events'

/** How many times one request's event stream is resumed after the server closed it. */
export const MAX_STREAM_RESUMES = 20

/** Headers of a request after initialize. */
export function httpSessionHeaders(state: McpServerState, method: string): Record<string, string> {
  if (method === 'initialize') return {}
  return {
    ...(state.httpSessionId ? { 'Mcp-Session-Id': state.httpSessionId } : {}),
    ...(state.protocolVersion && mcpRevisionAtLeast(state.protocolVersion, MCP_HTTP_VERSION_HEADER_SINCE)
      ? { 'MCP-Protocol-Version': state.protocolVersion }
      : {}),
  }
}

/** Keeps the session an initialize answer assigned (a new initialize starts a new one). */
export function noteHttpSession(state: McpServerState, method: string, response: { headers: { get(name: string): string | null } }): void {
  if (method !== 'initialize') return
  const session = response.headers.get('mcp-session-id')
  // Visible ASCII only (0x21-0x7E), as the specification requires of the server.
  state.httpSessionId = session && /^[\x21-\x7e]{1,256}$/.test(session) ? session : undefined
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
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, cursor.retryMs ?? 1000)
    signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason) }, { once: true })
  })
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
