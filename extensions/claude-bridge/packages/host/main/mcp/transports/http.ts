// Streamable HTTP transport for MCP servers (initialize, then one POST per message).

import { type McpResult, errorResult, externalToolResult } from '../tool-result'
import { sseEvents } from './sse-events'
import { httpFetch } from './http-fetch'
import { collectMcpList } from '../pagination'
import type { TransportContext } from './context'
import { fetchDeadline, fetchDispatcher } from './fetch-deadline'
import { mcpRequestDeadline, withProgressToken } from './request-deadline'
import { acceptInitialize, initializeRequest } from './handshake'
import { HttpStatusError, MAX_STREAM_RESUMES, httpFailure, renewHttpSession, currentRenewal, httpSessionHeaders, noteHttpSession, resumeHttpStream } from './http-session'
import type { SseCursor } from './sse-events'
import { mcpFrames } from '../server-frames'
import { McpStreamLostError, discoverStateless, statelessBody, statelessRounds, statelessTools, type McpBody, type McpReply } from './stateless'

/** A bad URL, policy/auth refusal or JSON-RPC schema error needs attention.
 * Connection reset/refusal, temporary DNS and unavailable gateways can recover. */
export function retryableHttpHandshake(error: unknown): boolean {
  if (error instanceof HttpStatusError) return [502, 503, 504].includes(error.status)
  const temporary = ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET']
  for (const candidate of [error, error instanceof Error ? error.cause : null]) {
    if (candidate instanceof Error && temporary.includes((candidate as NodeJS.ErrnoException).code ?? '')) return true
  }
  return false
}

/** A handshake-era server answers the unknown server/discover any way at all:
 *  any status, any body, a closed stream. All of it means "use initialize";
 *  only a server that cannot be reached fails the connect (stateless.ts). */
export function httpProbeFailure(error: unknown): 'answer' | 'unsure' | false {
  if (error instanceof HttpStatusError)
    return retryableHttpHandshake(error) || error.status === 401 || error.status === 403 ? 'unsure' : 'answer'
  const unreachable = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT']
  for (const candidate of [error, error instanceof Error ? error.cause : null]) {
    if (candidate instanceof Error && unreachable.includes((candidate as NodeJS.ErrnoException).code ?? '')) return false
  }
  return 'unsure'
}

export async function connectHttp(ctx: TransportContext, id: string): Promise<void> {
  const state = ctx.servers.get(id)!
  if (!state.config.url) throw new Error('HTTP server URL is required')

  state.httpSessionId = undefined
  state.protocolVersion = undefined
  if (!await discoverStateless(ctx, id, 'http', body => httpJsonRpcAuth(ctx, id, body), httpProbeFailure)) {
    ctx.appendLog(id, 'info', `[http] POST ${state.config.url} → initialize`)
    const initResult = await httpJsonRpcAuth(ctx, id, initializeRequest(state.nextRequestId++))
    if (initResult.error) {
      ctx.appendLog(id, 'error', `[http] initialize error: ${initResult.error.message}`)
      throw new Error(initResult.error.message)
    }
    acceptInitialize(ctx, id, 'http', initResult.result)
    await httpJsonRpcAuth(ctx, id, { jsonrpc: '2.0', method: 'notifications/initialized' })
  }

  ctx.appendLog(id, 'info', '[http] → tools/list')
  const tools = statelessTools(ctx, id, await collectMcpList<any>(async (method, params) => {
    const response = await httpJsonRpcAuth(ctx, id, {
      jsonrpc: '2.0', id: state.nextRequestId++, method, params,
    })
    if (response.error) throw new Error(response.error.message)
    return response.result
  }, 'tools/list', 'tools'))
  state.tools = tools.map((tool: { name: string }) => tool.name)
  state.toolSchemas.clear()
  for (const tool of tools) {
    state.toolSchemas.set(tool.name, tool)
  }
  ctx.appendLog(id, 'info', `[http] ← tools/list: ${state.tools.length} tools (${state.tools.slice(0, 5).join(', ')}${state.tools.length > 5 ? ', …' : ''})`)
}

export async function callHttpTool(
  ctx: TransportContext,
  id: string,
  toolName: string,
  input: Record<string, unknown>,
): Promise<McpResult> {
  const state = ctx.servers.get(id)!

  const reqId = state.nextRequestId++
  const result = await httpJsonRpcAuth(ctx, id, {
    jsonrpc: '2.0',
    id: reqId,
    method: 'tools/call',
    params: withProgressToken('tools/call', reqId, { name: toolName, arguments: input }),
  })

  return result.error ? errorResult(result.error.message) : externalToolResult(result.result, state.toolSchemas.get(toolName))
}

/** One request to its final answer (stateless input rounds: stateless.ts). */
export async function httpJsonRpcAuth(ctx: TransportContext, id: string, body: McpBody, renewed = false): Promise<McpReply> {
  const state = ctx.servers.get(id)!
  const pending = currentRenewal(state, ctx)
  if (pending) await pending
  ctx.shutdownSignal?.throwIfAborted()
  return statelessRounds(ctx, state, body, next => httpJsonRpcOnce(ctx, id, next, renewed))
}

/**
 * Auth-aware JSON-RPC: builds headers (incl. Bearer for OAuth servers), sends,
 * retries once on 401 after refreshing the token. Throws on unrecoverable 401
 * so the UI can prompt for re-authorization.
 */
async function httpJsonRpcOnce(ctx: TransportContext, id: string, request: McpBody, renewed: boolean): Promise<McpReply> {
  const state = ctx.servers.get(id)!
  const url = state.config.url!
  const body = statelessBody(state, request)

  const method = String(body.method)
  const deadline = fetchDeadline(method)
  const dispatcher = await fetchDispatcher(deadline)
  // Bound even an SSE stream with continuous progress.
  const total = AbortSignal.timeout(mcpRequestDeadline(method).maxMs)
  const signal = ctx.shutdownSignal ? AbortSignal.any([ctx.shutdownSignal, total]) : total
  let headers = { ...await ctx.buildHttpHeaders(id), ...httpSessionHeaders(state, body) }
  let res = await httpFetch(url, headers, body, signal, dispatcher)

  if (res.status === 401) {
    // RFC 9728: server may advertise its authorization server via the
    // `WWW-Authenticate: Bearer resource_metadata="<url>"` challenge.
    // If we don't have OAuth configured yet, use that hint to auto-discover.
    if (!state.config.oauth) {
      const discovered = await tryDiscoverOAuthFrom401(ctx, id, res)
      if (discovered) {
        throw new Error(`OAuth required. Auto-detected authorization server: ${discovered}. Reconnect this server to authorize.`)
      }
      throw new Error(`HTTP 401 — authorization required`)
    }
    // Try refresh once, then retry
    const refreshed = await ctx.tryRefreshTokens(id)
    if (!refreshed) {
      throw new Error('OAuth authorization required — please reconnect this server')
    }
    headers = { ...await ctx.buildHttpHeaders(id), ...httpSessionHeaders(state, body) }
    res = await httpFetch(url, headers, body, signal, dispatcher)
    if (res.status === 401) {
      throw new Error('OAuth authorization expired — please reconnect this server')
    }
  }

  const sent = headers['Mcp-Session-Id']
  if (res.status === 404 && method !== 'initialize' && sent && !renewed) {
    // The server ended the session: initialize again, then send this once more.
    void res.body?.cancel().catch(() => {})
    signal.throwIfAborted()
    await renewHttpSession(ctx, id, state, sent, connectHttp)
    signal.throwIfAborted()
    return httpJsonRpcOnce(ctx, id, request, true)
  }
  noteHttpSession(state, method, res, headers)

  if (res.status === 202) {
    void res.body?.cancel().catch(() => {})
    return {}
  }
  if (!res.ok) return httpFailure(state, res)

  // Read the entire batch. Only an error may lack the id of this single POST.
  let prompts: AbortController | undefined
  function frame(parsed: unknown): McpReply | undefined {
    let matched: McpReply | undefined
    let failure: McpReply | undefined
    for (const message of mcpFrames(parsed)) {
      if (message.method) {
        if (method === 'tools/call' && body.id !== undefined && message.method === 'notifications/progress' &&
            message.params?.progressToken === body.id) ctx.onProgress?.()
        if (message.method === 'elicitation/create') prompts ??= new AbortController()
        ctx.handleServerMessage(id, message, reply => {
          if (signal.aborted || ctx.servers.get(id) !== state || state.config.url !== url) return
          // A response to a server request is acknowledged with HTTP 202.
          // Never feed the acknowledgement back into the request dispatcher.
          void httpFetch(url, headers, reply, signal, dispatcher).then(ack => {
            void ack.body?.cancel().catch(() => {})
            if (!ack.ok) ctx.appendLog(id, 'error', '[http] reply rejected: ' + ack.status)
          }).catch(() => {
            if (!signal.aborted) ctx.appendLog(id, 'error', '[http] failed to send server response')
          })
        }, prompts?.signal)
      } else if (body.id !== undefined && message.id === body.id && ('result' in message || 'error' in message)) {
        matched ??= message
      } else if (body.id !== undefined && message.id === null && message.error) {
        failure ??= { error: message.error }
      }
    }
    return matched ?? failure
  }

  try {
    if (!res.headers.get('content-type')?.includes('text/event-stream')) {
      const text = await res.text()
      if (body.id === undefined && !text.trim()) return {}
      const reply = frame(JSON.parse(text))
      if (reply || body.id === undefined) return reply ?? {}
      throw new Error('MCP JSON response contained no matching reply')
    }
    const cursor: SseCursor = {}
    for (let resumed = 0, stream = res; ; resumed++, stream = await resumeHttpStream(url, headers, cursor, signal, dispatcher)) {
      for await (const { data } of sseEvents(stream, cursor)) {
        let parsed
        try { parsed = JSON.parse(data) } catch { continue }
        const reply = frame(parsed)
        if (reply) return reply
      }
      if (body.id === undefined) return {}
      if (!cursor.id || resumed >= MAX_STREAM_RESUMES) throw new McpStreamLostError('MCP event stream closed before the matching reply')
    }
  } finally {
    prompts?.abort()
  }
}

/**
 * Parse the WWW-Authenticate challenge on a 401 response and, if it points
 * to a Protected Resource Metadata document (RFC 9728), fetch that doc and
 * populate the server's `oauth.authServerUrl` so the user can immediately
 * run the authorize flow. Returns the discovered AS URL or null.
 */
async function tryDiscoverOAuthFrom401(
  ctx: TransportContext,
  id: string,
  res: Response,
): Promise<string | null> {
  const challenge = res.headers.get('www-authenticate') || res.headers.get('WWW-Authenticate')
  if (!challenge) return null
  const match = challenge.match(/resource_metadata\s*=\s*"?([^",\s]+)"?/i)
  if (!match) return null
  const prmUrl = match[1]
  try {
    // Same mild check as for the AS URL below — accept http(s) only.
    const prmParsed = new URL(prmUrl)
    if (prmParsed.protocol !== 'http:' && prmParsed.protocol !== 'https:') return null
    const prmRes = await fetch(prmUrl, { signal: ctx.shutdownSignal })
    if (!prmRes.ok) return null
    const prm = await prmRes.json() as { authorization_servers?: unknown; scopes_supported?: unknown } | null
    const authServers = prm?.authorization_servers
    if (!Array.isArray(authServers) || authServers.length === 0) return null
    const asRaw = authServers[0]
    if (typeof asRaw !== 'string') return null
    // Minimal safety: only accept well-formed http(s) URLs. Private
    // networks may use http:// internal hosts, so we don't block
    // those — but we do block file://, javascript:, data: and malformed
    // inputs that would crash `new URL()` downstream.
    let parsed: URL
    try { parsed = new URL(asRaw) } catch { return null }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    const asUrl = parsed.toString().replace(/\/$/, '')
    const scopes: string[] | undefined = Array.isArray(prm?.scopes_supported) ? prm.scopes_supported : undefined

    ctx.setDiscoveredOAuthMetadata(id, asUrl, scopes)
    return asUrl
  } catch {
    return null
  }
}
