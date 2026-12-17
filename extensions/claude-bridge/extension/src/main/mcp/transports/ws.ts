// WebSocket transport for MCP servers.
//
// Server runs a ws:// endpoint; we JSON-RPC over it with full duplex. Used
// primarily for servers that need to push server-initiated requests (e.g.
// elicitation), which streamable HTTP doesn't support cleanly.

import WebSocket from 'ws'
import { resolveEnvVars } from '../discovery'
import { loadTokens } from '@kamin/bridge-host/main/mcp/oauth-store'
import { type McpResult, errorResult, externalToolResult } from '@kamin/bridge-host/main/mcp/tool-result'
import { collectMcpList } from '@kamin/bridge-host/main/mcp/pagination'
import type { TransportContext } from './context'
import { awaitMcpReply, endMcpStream, withProgressToken } from './request-deadline'

export async function connectWs(ctx: TransportContext, id: string): Promise<void> {
  const state = ctx.servers.get(id)!
  const url = state.config.url
  if (!url) throw new Error('WebSocket server URL is required')

  const headers: Record<string, string> = {}
  if (state.config.headers) {
    for (const [k, v] of Object.entries(state.config.headers)) headers[k] = resolveEnvVars(v)
  }
  if (state.config.oauth) {
    const tokens = loadTokens(id)
    if (tokens) headers['Authorization'] = `Bearer ${tokens.access_token}`
  }

  ctx.appendLog(id, 'info', `[ws] connecting to ${url}`)
  await new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(url, { headers })
    state.ws = ws
    const fail = (err: Error) => {
      clearTimeout(timeout)
      reject(err)
      if (state.ws !== ws) return
      state.ws = undefined
      try { ws.close() } catch {}
      endMcpStream(ctx, id, state, err)
    }
    const timeout = setTimeout(() => fail(new Error('WebSocket connect timeout (30s)')), 30000)

    ws.on('open', () => { clearTimeout(timeout); ctx.appendLog(id, 'info', '[ws] open'); resolve() })
    ws.on('error', fail)
    ws.on('close', () => fail(new Error('MCP WebSocket closed')))
    ws.on('message', (data: WebSocket.RawData) => {
      if (state.ws !== ws) return
      try {
        const msg = JSON.parse(data.toString())
        ctx.handleServerMessage(id, msg, (response) => {
          try { ws.send(JSON.stringify(response)) } catch { /* closed */ }
        })
      } catch {
        // ignore non-JSON frames
      }
    })
  })

  // initialize
  ctx.appendLog(id, 'info', '[ws] → initialize')
  const initResult: any = await wsJsonRpc(ctx, id, {
    jsonrpc: '2.0', id: state.nextRequestId++, method: 'initialize',
    params: {
      protocolVersion: '2024-11-05',
      capabilities: { sampling: {}, elicitation: {} },
      clientInfo: { name: 'open-claude-bridge', version: '4.0.0' },
    },
  })
  state.capabilities = initResult?.capabilities ?? {}
  ctx.appendLog(id, 'info', initResult?.serverInfo?.name
    ? `[ws] ← initialize ok: server "${initResult.serverInfo.name}" v${initResult.serverInfo.version ?? '?'}`
    : '[ws] ← initialize ok')

  // initialized notification
  state.ws!.send(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))

  // tools/list
  ctx.appendLog(id, 'info', '[ws] → tools/list')
  const tools = await collectMcpList<any>((method, params) => wsJsonRpc(ctx, id, {
    jsonrpc: '2.0', id: state.nextRequestId++, method, params,
  }), 'tools/list', 'tools')
  state.tools = tools.map((tool: { name: string }) => tool.name)
  state.toolSchemas.clear()
  for (const tool of tools) state.toolSchemas.set(tool.name, tool)
  ctx.appendLog(id, 'info', `[ws] ← tools/list: ${state.tools.length} tools`)
}

export async function callWsTool(
  ctx: TransportContext,
  id: string,
  toolName: string,
  input: Record<string, unknown>,
): Promise<McpResult> {
  const state = ctx.servers.get(id)!
  try {
    const result = await wsJsonRpc(ctx, id, {
      jsonrpc: '2.0', id: state.nextRequestId++, method: 'tools/call',
      params: { name: toolName, arguments: input },
    })
    return externalToolResult(result)
  } catch (err) {
    return errorResult(err instanceof Error ? err.message : String(err))
  }
}

/** Send a JSON-RPC request over WebSocket and await the matching response. */
export async function wsJsonRpc(ctx: TransportContext, id: string, body: Record<string, unknown>): Promise<unknown> {
  const state = ctx.servers.get(id)!
  ctx.shutdownSignal?.throwIfAborted()
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
    return Promise.reject(new Error('WebSocket not open'))
  }
  const reqId = body.id as number
  // Notifications (no id) → fire-and-forget, no pending entry.
  if (reqId === undefined) {
    state.ws.send(JSON.stringify(body))
    return Promise.resolve(undefined)
  }
  const ws = state.ws
  const method = String(body.method)
  const reply = awaitMcpReply<any>(state, reqId, {
    method,
    signal: ctx.shutdownSignal,
    onProgress: ctx.onProgress,
    cancel: (requestId, reason) => {
      try {
        ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId, reason } }))
      } catch { /* closed */ }
    },
  })
  const params = (body.params ?? {}) as Record<string, unknown>
  const entry = state.pendingRequests.get(reqId)
  try {
    ws.send(JSON.stringify({ ...body, params: withProgressToken(method, reqId, params) }), error => {
      if (error) entry?.reject(error)
    })
  } catch (err) {
    entry?.reject(err instanceof Error ? err : new Error(String(err)))
  }
  const msg = await reply
  if (msg?.error) throw new Error(msg.error.message)
  return msg?.result
}
