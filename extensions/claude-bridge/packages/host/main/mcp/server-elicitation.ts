import { randomUUID } from 'crypto'
import type { IpcMainEvent } from '@kaminide/host-compat'
import type { MessageHandlerCtx } from './server-message-handlers'
import type { McpServerState } from './transports/context'
import { MCP_ELICITATION_TIMEOUT_MS, noteMcpActivity } from './transports/request-deadline'
import { callerOf, callingTabs } from './elicitation-callers'
import { relayToTab, type RelayQuestion } from '../ws/session-socket'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'

export const CANCELLED = Symbol('cancelled MCP request')

type ElicitParams = { message?: string, requestedSchema?: unknown, mode?: unknown, url?: unknown, elicitationId?: unknown }

/** The question as the chat's Bridge server takes it (its hooks and card). */
function relayQuestion(state: McpServerState, params: ElicitParams | undefined): RelayQuestion {
  const url = params?.mode === 'url'
  return {
    serverName: state.config.name,
    mode: url ? 'url' : 'form',
    message: typeof params?.message === 'string' ? params.message : '',
    ...(url ? { url: params?.url as string } : params?.requestedSchema ? { requestedSchema: params.requestedSchema as Record<string, unknown> } : {}),
    ...(typeof params?.elicitationId === 'string' ? { elicitationId: params.elicitationId } : {}),
  }
}

/** Asks the person. The question of a calling chat is asked in that chat: by its
 *  Bridge server, or by this client's own form when that server cannot take it.
 *  `tabId`: the chat whose request the server is answering, when it is known. */
export function elicit(ctx: MessageHandlerCtx, serverId: string, state: McpServerState,
  msg: { id: string | number, params?: ElicitParams },
  signal?: AbortSignal, tabId?: string | null): Promise<unknown> {
  const pending = state.elicitations ??= new Map()
  const id = msg.id
  if (pending.has(id) || signal?.aborted) return Promise.resolve(CANCELLED)

  return new Promise(resolve => {
    const requestId = randomUUID()
    const channel = `mcp-elicitation-response:${requestId}`
    const relay = new AbortController()
    const caller = callerOf(serverId, tabId)
    const asker = caller ? { tabId: caller.tabId } : { calledFrom: callingTabs(serverId) }
    let detach: (() => void) | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const cancel = () => settle(CANCELLED)
    const callEnded = () => settle({ action: 'cancel' })
    function settle(value: unknown) {
      if (pending.get(id) !== cancel) return
      pending.delete(id)
      signal?.removeEventListener('abort', cancel)
      caller?.release()
      if (timer) clearTimeout(timer)
      relay.abort()
      if (detach) {
        try { detach() } catch { /* host closed */ }
        try { emitPageEvent(ctx.window.webContents, 'mcp-elicitation-resolved', requestId) } catch { /* view closed */ }
      }
      if (value !== CANCELLED) noteMcpActivity(state)
      resolve(value)
    }
    // A cancellation may arrive before the host module finishes loading.
    pending.set(id, cancel)
    signal?.addEventListener('abort', cancel, { once: true })
    caller?.ended.addEventListener('abort', callEnded, { once: true })
    noteMcpActivity(state)
    const answer = caller && relayToTab(caller.tabId, relayQuestion(state, msg.params), relay.signal)
    if (answer) {
      timer = setTimeout(() => settle({ action: 'cancel' }), MCP_ELICITATION_TIMEOUT_MS)
      timer.unref?.()
      void answer.then(settle)
      return
    }
    const dismiss = () => settle({ action: 'dismiss' })
    void import('@kaminide/host-compat').then(({ ipcMain }) => {
      if (pending.get(id) !== cancel || ctx.servers.get(serverId) !== state) return cancel()
      const listener = (_event: IpcMainEvent, payload: unknown) => settle(payload)
      ipcMain.on(channel, listener)
      detach = () => ipcMain.removeListener(channel, listener)
      timer = setTimeout(dismiss, MCP_ELICITATION_TIMEOUT_MS)
      timer.unref?.()
      emitPageEvent(ctx.window.webContents, 'mcp-elicitation-request', {
        requestId, serverId, serverName: state.config.name,
        message: msg.params?.message, requestedSchema: msg.params?.requestedSchema,
        ...asker,
      })
    }).catch(dismiss)
  })
}
