// Legacy SSE transport (MCP 2024-11-05 HTTP+SSE).
//
// Old transport: client opens a long-lived GET /sse, server sends an
// `endpoint` event whose data is the URL to POST JSON-RPC requests to.
// Responses come back as `message` events on the SSE stream, matched
// by JSON-RPC id. Rider's MCP plugin still uses this transport; the
// unified streamable-http path (POST /sse) returns 405 because /sse
// only accepts GET.

import type { TransportContext } from './context'
import { collectMcpList } from '@kamin/bridge-host/main/mcp/pagination'
import { sseEvents } from '@kamin/bridge-host/main/mcp/transports/sse-events'
import { awaitMcpReply, endMcpStream, mcpRequestDeadline, withProgressToken } from './request-deadline'

export async function connectSseLegacy(ctx: TransportContext, id: string): Promise<void> {
  const state = ctx.servers.get(id)!
  const url = state.config.url
  if (!url) throw new Error('SSE server URL is required')

  const abort = new AbortController()
  state.sseAbort = abort

  const headers = await ctx.buildHttpHeaders(id)
  headers['Accept'] = 'text/event-stream'

  ctx.appendLog(id, 'info', `[sse] GET ${url}`)
  const res = await fetch(url, { method: 'GET', headers, signal: abort.signal })
  if (!res.ok || !res.body) {
    ctx.appendLog(id, 'error', `[sse] HTTP ${res.status} opening stream`)
    throw new Error(`HTTP ${res.status} opening SSE stream`)
  }
  ctx.appendLog(id, 'info', `[sse] stream open (${res.status})`)

  const endpoint = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Timed out waiting for SSE endpoint event (10s)'))
      abort.abort()
    }, 10_000)
    void sseReaderLoop(ctx, id, res, abort, value => {
      clearTimeout(timer)
      resolve(value)
    }).catch(err => {
      clearTimeout(timer)
      const error = err instanceof Error ? err : new Error(String(err))
      reject(error)
      if (state.sseAbort !== abort || abort.signal.aborted) return
      abort.abort()
      state.sseMessageEndpoint = undefined
      endMcpStream(ctx, id, state, error)
    })
  })
  abort.signal.throwIfAborted()
  // Endpoint may be relative (`/message?sessionId=...`). Resolve against the
  // GET URL's origin so we have an absolute POST target.
  state.sseMessageEndpoint = endpoint.startsWith('http') ? endpoint : new URL(endpoint, url).toString()
  ctx.appendLog(id, 'info', `[sse] message endpoint: ${state.sseMessageEndpoint}`)

  const initResult = await sseJsonRpcRequest(ctx, id, {
    jsonrpc: '2.0',
    id: state.nextRequestId++,
    method: 'initialize',
    params: {
      protocolVersion: '2024-11-05',
      capabilities: { sampling: {}, elicitation: {} },
      clientInfo: { name: 'open-claude-bridge', version: '4.0.0' },
    },
  })
  state.capabilities = (initResult as any)?.capabilities ?? {}

  await ssePostMessage(ctx, id, { jsonrpc: '2.0', method: 'notifications/initialized' })

  const tools = await collectMcpList<any>((method, params) => sseJsonRpcRequest(ctx, id, {
    jsonrpc: '2.0', id: state.nextRequestId++, method, params,
  }), 'tools/list', 'tools')
  state.tools = tools.map((tool: { name: string }) => tool.name)
  state.toolSchemas.clear()
  for (const tool of tools) state.toolSchemas.set(tool.name, tool)
  ctx.appendLog(id, 'info', `[sse] ← tools/list: ${state.tools.length} tools`)
}

async function sseReaderLoop(
  ctx: TransportContext, id: string, res: Response, owner: AbortController, endpoint: (url: string) => void,
): Promise<void> {
  const state = ctx.servers.get(id)!
  for await (const { event, data } of sseEvents(res)) {
    if (owner.signal.aborted || state.sseAbort !== owner) throw new Error('SSE connection closed')
    if (event === 'endpoint' && data) {
      endpoint(data)
      continue
    }
    if (event !== 'message' || !data) continue
    let msg
    try { msg = JSON.parse(data) } catch { continue }
    if (!msg || typeof msg !== 'object') continue
    if (msg.method) {
      ctx.handleServerMessage(id, msg, reply => {
        if (owner.signal.aborted || ctx.servers.get(id)?.sseAbort !== owner) return
        void ssePostMessage(ctx, id, reply).catch(() => {
          if (!owner.signal.aborted) ctx.appendLog(id, 'error', '[sse] failed to send server response')
        })
      })
      continue
    }
    const pending = state.pendingRequests.get(msg.id)
    if (msg.error) pending?.reject(new Error(msg.error.message))
    else if ('result' in msg) pending?.resolve(msg.result)
  }
  throw new Error('MCP SSE stream closed')
}

/** Send a JSON-RPC request via POST to the SSE endpoint, await matching
 *  response on the open stream. */
export async function sseJsonRpcRequest(
  ctx: TransportContext,
  id: string,
  body: Record<string, unknown>,
): Promise<unknown> {
  const state = ctx.servers.get(id)!
  if (!state.sseMessageEndpoint) throw new Error('SSE endpoint not yet negotiated')
  const endpoint = state.sseMessageEndpoint
  const owner = state.sseAbort
  const reqId = body.id as number
  const headers = await ctx.buildHttpHeaders(id)
  headers['Content-Type'] = 'application/json'
  ctx.shutdownSignal?.throwIfAborted()
  owner?.signal.throwIfAborted()
  if (state.sseAbort !== owner) throw new Error('SSE connection changed')
  const method = String(body.method)
  // A call may be cancelled after POST has returned 202, while its response
  // is still pending on the shared stream. Cancellation settles only this
  // request; the stream and other calls on it stay open.
  const responsePromise = awaitMcpReply<unknown>(state, reqId, {
    method,
    signal: ctx.shutdownSignal,
    onProgress: ctx.onProgress,
    cancel: (requestId, reason) => {
      // The request signal has already fired. Notify over the still-live
      // connection without reopening a closed or replaced session.
      if (state.sseAbort !== owner || owner?.signal.aborted) return
      const timeout = AbortSignal.timeout(5000)
      const shutdownSignal = owner ? AbortSignal.any([owner.signal, timeout]) : timeout
      void ssePostMessage({ ...ctx, shutdownSignal }, id, {
        jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId, reason },
      }).catch(() => {})
    },
  })
  const params = (body.params ?? {}) as Record<string, unknown>
  // Observe the response promise immediately: disposal rejects it even while
  // the POST itself is still waiting for headers.
  const post = new AbortController()
  const signals = [post.signal, AbortSignal.timeout(mcpRequestDeadline(method).maxMs)]
  if (ctx.shutdownSignal) signals.push(ctx.shutdownSignal)
  const signal = AbortSignal.any(signals)
  const posted = fetch(endpoint, {
    method: 'POST', headers, body: JSON.stringify({ ...body, params: withProgressToken(method, reqId, params) }), signal,
  }).then(async res => {
    if (!res.ok && res.status !== 202) throw new Error(`SSE POST ${res.status}: ${await res.text().catch(() => '')}`)
  })
  try {
    const [result] = await Promise.all([responsePromise, posted])
    return result
  } finally {
    post.abort()
    state.pendingRequests.get(reqId)?.reject(new Error('MCP request abandoned'))
  }
}

/** Post a notification or a response to a server-initiated request. */
async function ssePostMessage(
  ctx: TransportContext,
  id: string,
  body: Record<string, unknown>,
): Promise<void> {
  const state = ctx.servers.get(id)!
  if (!state.sseMessageEndpoint) throw new Error('SSE endpoint not yet negotiated')
  const endpoint = state.sseMessageEndpoint
  const owner = state.sseAbort
  const headers = await ctx.buildHttpHeaders(id)
  if (owner !== state.sseAbort || owner?.signal.aborted) return
  headers['Content-Type'] = 'application/json'
  const signals = [AbortSignal.timeout(mcpRequestDeadline(String(body.method)).maxMs)]
  if (ctx.shutdownSignal) signals.push(ctx.shutdownSignal)
  if (owner) signals.push(owner.signal)
  const ack = await fetch(endpoint, {
    method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.any(signals),
  })
  void ack.body?.cancel().catch(() => {})
  if (!ack.ok) throw new Error('SSE POST failed: ' + ack.status)
}
