import { randomUUID } from 'crypto'
import type { IpcMainEvent } from '@kaminide/host-compat'
import type { MessageHandlerCtx } from './server-message-handlers'
import type { McpServerState } from './transports/context'
import { MCP_ELICITATION_TIMEOUT_MS, noteMcpActivity } from './transports/request-deadline'

export const CANCELLED = Symbol('cancelled MCP request')

export function elicit(ctx: MessageHandlerCtx, serverId: string, state: McpServerState,
  msg: { id: string | number, params?: { message?: string, requestedSchema?: unknown } },
  signal?: AbortSignal): Promise<unknown> {
  const pending = state.elicitations ??= new Map()
  const id = msg.id
  if (pending.has(id) || signal?.aborted) return Promise.resolve(CANCELLED)

  return new Promise(resolve => {
    const requestId = randomUUID()
    const channel = `mcp-elicitation-response:${requestId}`
    let detach: (() => void) | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const cancel = () => settle(CANCELLED)
    function settle(value: unknown) {
      if (pending.get(id) !== cancel) return
      pending.delete(id)
      signal?.removeEventListener('abort', cancel)
      if (timer) clearTimeout(timer)
      if (detach) {
        try { detach() } catch { /* host closed */ }
        try { ctx.window.webContents.send('mcp-elicitation-resolved', requestId) } catch { /* view closed */ }
      }
      if (value !== CANCELLED) noteMcpActivity(state)
      resolve(value)
    }
    // A cancellation may arrive before the host module finishes loading.
    pending.set(id, cancel)
    signal?.addEventListener('abort', cancel, { once: true })
    noteMcpActivity(state)
    const dismiss = () => settle({ action: 'dismiss' })
    void import('@kaminide/host-compat').then(({ ipcMain }) => {
      if (pending.get(id) !== cancel || ctx.servers.get(serverId) !== state) return cancel()
      const listener = (_event: IpcMainEvent, payload: unknown) => settle(payload)
      ipcMain.on(channel, listener)
      detach = () => ipcMain.removeListener(channel, listener)
      timer = setTimeout(dismiss, MCP_ELICITATION_TIMEOUT_MS)
      timer.unref?.()
      ctx.window.webContents.send('mcp-elicitation-request', {
        requestId, serverId, serverName: state.config.name,
        message: msg.params?.message, requestedSchema: msg.params?.requestedSchema,
      })
    }).catch(dismiss)
  })
}
