import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import WebSocket, { WebSocketServer } from 'ws'
import { expect, it, vi } from 'vitest'
import type { McpServerState, TransportContext } from './context'
import { callWsTool, connectWs, wsJsonRpc } from './ws'
import { rejectPendingMcpRequests } from './request-deadline'

vi.mock('@kamin/bridge-host/main/mcp/oauth-store', () => ({}))
vi.mock('../discovery', () => ({}))

it.each([false, true])('handles a closed WebSocket only for its owner, replaced %s', async replaced => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  server.on('connection', socket => socket.on('message', bytes => {
    const { id, method } = JSON.parse(bytes.toString())
    if (method === 'tools/call') return socket.close()
    if (id !== undefined) socket.send(JSON.stringify({ id, result: { tools: [{ name: 'fixture' }] } }))
  }))
  const state = {
    config: { url: 'ws://127.0.0.1:' + (server.address() as AddressInfo).port, type: 'ws' },
    status: 'connecting', nextRequestId: 1, pendingRequests: new Map(), toolSchemas: new Map(),
  } as McpServerState
  const ctx = {
    servers: new Map([['w', state]]), appendLog: vi.fn(), notifyChanged: vi.fn(), onUnexpectedDisconnect: vi.fn(),
    handleServerMessage: (_id: string, msg: { id: number }) => state.pendingRequests.get(msg.id)?.resolve(msg),
  } as unknown as TransportContext
  try {
    await connectWs(ctx, 'w')
    state.status = 'connected'
    const socket = state.ws!
    const closed = once(socket, 'close')
    if (replaced) {
      state.ws = {} as WebSocket
      socket.close()
      await closed
      expect(state.status).toBe('connected')
      expect(state.tools).toEqual(['fixture'])
      expect(ctx.onUnexpectedDisconnect).not.toHaveBeenCalled()
    } else {
      const pending = callWsTool(ctx, 'w', 'fixture', {})
      await closed
      expect(state.pendingRequests.size).toBe(0)
      expect((await pending).isError).toBe(true)
      expect(ctx.onUnexpectedDisconnect).toHaveBeenCalledOnce()
    }
  } finally {
    rejectPendingMcpRequests(state, new Error('test cleanup'))
    for (const socket of server.clients) socket.terminate()
    server.close()
  }
})

it('does not write a pre-cancelled request or retain a failed send', async () => {
  const send = vi.fn(() => { throw new Error('send failed') })
  const state = { ws: { readyState: WebSocket.OPEN, send }, pendingRequests: new Map() } as unknown as McpServerState
  const ctx = { servers: new Map([['w', state]]) } as TransportContext
  const body = { method: 'tools/call', id: 1 }
  await expect(wsJsonRpc({ ...ctx, shutdownSignal: AbortSignal.abort() }, 'w', body)).rejects.toThrow()
  expect(send).not.toHaveBeenCalled()
  await expect(wsJsonRpc(ctx, 'w', body)).rejects.toThrow('send failed')
  expect(state.pendingRequests.size).toBe(0)
})
