import { randomUUID } from 'crypto'
import type { IpcMainEvent } from '@kaminide/host-compat'
import type { MessageHandlerCtx } from './server-message-handlers'
import type { McpServerState } from './transports/context'
import { MCP_ELICITATION_TIMEOUT_MS, noteMcpActivity } from './transports/request-deadline'
import { callerOf } from './elicitation-callers'
import { exposedToolName } from './content-catalog'
import { relayToTab, type RelayAnswer } from '../ws/session-socket'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'

export const CANCELLED = Symbol('cancelled MCP request')

type ElicitParams = { message?: string, requestedSchema?: unknown, mode?: unknown, url?: unknown, elicitationId?: unknown }

/** The question of a server one chat is calling goes to that chat's Bridge
 *  server (its hooks and card); undefined leaves it to this client's dialog. */
function relayed(state: McpServerState, params: ElicitParams | undefined, signal: AbortSignal): Promise<RelayAnswer> | undefined {
  const caller = callerOf(name => state.tools.some(raw => exposedToolName(state, raw) === name))
  if (!caller) return undefined
  const stopper = new AbortController()
  const stop = () => stopper.abort()
  signal.addEventListener('abort', stop, { once: true })
  caller.ended.addEventListener('abort', stop, { once: true })
  const release = () => {
    caller.release()
    signal.removeEventListener('abort', stop)
  }
  const url = params?.mode === 'url'
  const answer = relayToTab(caller.tabId, {
    serverName: state.config.name,
    mode: url ? 'url' : 'form',
    message: typeof params?.message === 'string' ? params.message : '',
    ...(url ? { url: params?.url as string } : params?.requestedSchema ? { requestedSchema: params.requestedSchema as Record<string, unknown> } : {}),
    ...(typeof params?.elicitationId === 'string' ? { elicitationId: params.elicitationId } : {}),
  }, stopper.signal)
  if (!answer) release()
  return answer?.finally(release)
}

export function elicit(ctx: MessageHandlerCtx, serverId: string, state: McpServerState,
  msg: { id: string | number, params?: ElicitParams },
  signal?: AbortSignal): Promise<unknown> {
  const pending = state.elicitations ??= new Map()
  const id = msg.id
  if (pending.has(id) || signal?.aborted) return Promise.resolve(CANCELLED)

  return new Promise(resolve => {
    const requestId = randomUUID()
    const channel = `mcp-elicitation-response:${requestId}`
    const relay = new AbortController()
    let detach: (() => void) | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const cancel = () => settle(CANCELLED)
    function settle(value: unknown) {
      if (pending.get(id) !== cancel) return
      pending.delete(id)
      signal?.removeEventListener('abort', cancel)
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
    noteMcpActivity(state)
    const answer = relayed(state, msg.params, relay.signal)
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
      })
    }).catch(dismiss)
  })
}
