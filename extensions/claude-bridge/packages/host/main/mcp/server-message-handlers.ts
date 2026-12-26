// Inbound MCP message routing — handle server→client requests / notifications
// extracted from `manager.ts` (Sprint 2 / Stage C, C3 final). The manager
// passes a `MessageHandlerCtx` (slim view of its mutable state) so these
// remain pure functions over per-server state.

import { elicit, CANCELLED } from './server-elicitation'
import type { BrowserWindow } from '@kaminide/host-compat'
import type { McpServerState } from './transports/context'
import { refreshCatalog, type Catalog } from './catalog-refresh'
import { noteMcpProgress } from './transports/request-deadline'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'

export interface MessageHandlerCtx {
  servers: Map<string, McpServerState>
  window: BrowserWindow
  notifyChanged: () => void
  onToolsChanged: (() => void) | null
  /** Transport-agnostic outbound RPC — used to refetch tool/resource/prompt
   *  catalogs after `*_list_changed` notifications. */
  rpcRequest: (id: string, method: string, params: Record<string, unknown>) => Promise<unknown>
}

/** Top-level dispatcher — routes incoming server message to one of three
 *  paths: server-initiated request (id+method), notification (no id), or
 *  response to one of our pending requests (id only). */
export function handleServerMessage(
  ctx: MessageHandlerCtx,
  serverId: string,
  msg: any,
  sendResponse: (response: Record<string, unknown>) => void,
  signal?: AbortSignal,
  tabId?: string | null,
): void {
  const state = ctx.servers.get(serverId)
  if (!state) return

  // Server → client request (needs a response)
  if (msg.id !== undefined && typeof msg.method === 'string') {
    handleServerRequest(ctx, serverId, msg, signal, tabId).then(result => {
      if (result === CANCELLED) return
      sendResponse({ jsonrpc: '2.0', id: msg.id, result })
    }).catch(err => {
      sendResponse({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: err instanceof Error ? err.message : String(err) } })
    })
    return
  }

  // Notification
  if (msg.id === undefined && typeof msg.method === 'string') {
    handleServerNotification(ctx, serverId, msg)
    return
  }

  // Response to one of our requests
  if (msg.id !== undefined) {
    const pending = state.pendingRequests.get(msg.id)
    if (pending) {
      state.pendingRequests.delete(msg.id)
      if (pending.timer) clearTimeout(pending.timer)
      // stdio pending entries expect full msg (they read .result / .error on the
      // returned object); ws entries expect the same shape. Pass it through —
      // callers handle both shapes.
      pending.resolve(msg)
    }
  }
}

/**
 * Handle a request initiated by the MCP server. Currently:
 *  - `elicitation/create` → forwarded to the renderer (user prompt dialog)
 *  - `sampling/createMessage` → not supported (direct LLM access unavailable)
 *  - `ping` → echo
 *  - everything else → reject as unimplemented
 */
async function handleServerRequest(ctx: MessageHandlerCtx, serverId: string, msg: any, signal?: AbortSignal, tabId?: string | null): Promise<any> {
  const method = msg.method as string
  const state = ctx.servers.get(serverId)!

  if (method === 'elicitation/create') {
    return elicit(ctx, serverId, state, msg, signal, tabId)
  }

  if (method === 'sampling/createMessage') {
    // MCP server is asking us to run an LLM sampling turn. We don't have
    // direct LLM access (would need to route through an active PTY session
    // with careful context isolation), so report unsupported. Servers that
    // depend on this will fall back to their own strategies.
    throw new Error('sampling/createMessage is not implemented by open-claude-bridge')
  }

  if (method === 'ping') {
    return {}
  }

  throw new Error(`Unsupported server request: ${method}`)
}

/** Handle notifications (no id). Forwards progress / logs to the renderer
 *  and re-fetches tool/resource/prompt catalogs on `*_list_changed`. */
function handleServerNotification(ctx: MessageHandlerCtx, serverId: string, msg: any): void {
  const method = msg.method as string
  const state = ctx.servers.get(serverId)!

  if (method === 'notifications/cancelled') {
    state.elicitations?.get(msg.params?.requestId)?.()
    return
  }

  if (method === 'notifications/progress') {
    // A tool that reports progress is alive: restart its idle deadline.
    noteMcpProgress(state, msg.params?.progressToken)
    // Forward to renderer; UI may show a progress bar for long-running tools.
    try {
      emitPageEvent(ctx.window.webContents, 'mcp-progress', {
        serverId,
        serverName: state.config.name,
        progressToken: msg.params?.progressToken,
        progress: msg.params?.progress,
        total: msg.params?.total,
        message: msg.params?.message,
      })
    } catch { /* window may be closing */ }
    return
  }

  const changed = /^notifications\/(tools|resources|prompts)\/list_changed$/.exec(method)
  if (changed) {
    void refreshCatalog(ctx, serverId, state, changed[1] as Catalog).then(updated => {
      if (!updated) return
      ctx.notifyChanged()
      ctx.onToolsChanged?.()
    })
    return
  }

  if (method === 'notifications/message' || method === 'notifications/logMessage') {
    const level = msg.params?.level ?? 'info'
    const data = msg.params?.data ?? msg.params?.message ?? ''
    console.log(`[MCP ${state.config.name}] ${level}:`, typeof data === 'string' ? data : JSON.stringify(data))
    return
  }

  // Unknown notification → ignore
}
