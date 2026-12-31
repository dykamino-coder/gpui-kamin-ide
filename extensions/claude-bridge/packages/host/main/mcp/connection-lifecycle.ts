// Ending a connection, and sending one JSON-RPC request over whichever transport
// the server uses.

import { revokeIcon } from '../catalog-icons/registry'
import type { McpServerState, TransportContext } from './transports/context'
import { wsJsonRpc } from './transports/ws'
import { sseJsonRpcRequest } from './transports/sse-legacy'
import { httpJsonRpcAuth } from './transports/http'
import { stdioJsonRpc } from './transports/stdio'
import { rejectPendingMcpRequests } from './transports/request-deadline'
import { stopPeer } from '../lib/stop-peer'
import { endHttpSession } from './transports/http-session'
import { isStateless } from './transports/stateless'
import { McpRpcError } from './transports/rpc-error'

/** Tear down a server's transport + clear all in-flight state. Idempotent —
 *  safe to call when the server is already disconnected (state mutation is
 *  the same in both cases). Resolves all pending RPC promises with a
 *  "Server disconnected" error so callers don't hang forever. */
export function teardownServer(state: McpServerState | undefined): void {
  if (!state) return
  revokeIcon(state)
  endHttpSession(state)

  if (state.process) {
    const peer = state.process
    state.process = undefined
    stopPeer(peer)
  }
  if (state.ws) {
    try { state.ws.close() } catch { /* already closed */ }
    state.ws = undefined
  }
  if (state.sseAbort) {
    try { state.sseAbort.abort() } catch { /* already aborted */ }
    state.sseAbort = undefined
    state.sseMessageEndpoint = undefined
  }

  rejectPendingMcpRequests(state, new Error('Server disconnected'))
  state.status = 'disconnected'
  state.tools = []
  state.toolSchemas.clear()
  state.resources = []
  state.resourceTemplates = []
  state.prompts = []
  state.warning = undefined
  state.capabilities = {}
  state.inputBuffer = ''
}

/** Transport-agnostic JSON-RPC request dispatcher. Routes the call to the
 *  matching transport (stdio / http / sse / ws) based on the server's type.
 *  Bumps `state.nextRequestId` so concurrent calls each get a unique id. */
export async function dispatchRpcRequest(
  ctx: TransportContext,
  id: string,
  method: string,
  params: Record<string, unknown>,
): Promise<unknown> {
  ctx.shutdownSignal?.throwIfAborted()
  const state = ctx.servers.get(id)!
  // 2026-07-28 removed ping: server/discover is the stateless liveness request.
  if (method === 'ping' && isStateless(state)) method = 'server/discover'
  if (!state.config.type || state.config.type === 'stdio') return stdioJsonRpc(ctx, id, method, params)
  const body = { jsonrpc: '2.0', id: state.nextRequestId++, method, params }
  if (state.config.type === 'ws') return wsJsonRpc(ctx, id, body)
  if (state.config.type === 'sse') return sseJsonRpcRequest(ctx, id, body)
  if (state.config.type === 'http') {
    const res = await httpJsonRpcAuth(ctx, id, body)
    if (res.error) throw new McpRpcError(res.error)
    return res.result
  }
  throw new Error('Unsupported MCP transport')
}
