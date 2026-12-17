import { createServer, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { expect, it, vi } from 'vitest'
import type { McpServerState, TransportContext } from './context'
import { connectSseLegacy, sseJsonRpcRequest } from './sse-legacy'
import { sseEvents } from '@kamin/bridge-host/main/mcp/transports/sse-events'

it('preserves split UTF-8, adjacent mixed delimiters and multiline events', async () => {
  const bytes = Buffer.from(': hello\r\nevent: endpoint\r\ndata: /контент\r\n\r\ndata: one\ndata:two\n\ndata: 😺\r\r')
  for (const width of [1, 2, 3, 8, bytes.length]) {
    const stream = new ReadableStream({
      start(controller) {
        for (let i = 0; i < bytes.length; i += width) controller.enqueue(bytes.subarray(i, i + width))
        controller.close()
      },
    })
    const got = []
    for await (const event of sseEvents(new Response(stream))) got.push(event)
    expect(got).toEqual([
      { event: 'endpoint', data: '/контент' },
      { event: 'message', data: 'one\ntwo' },
      { event: 'message', data: '😺' },
    ])
    expect(stream.locked).toBe(false)
  }
})

it('routes adjacent replies, forwards cancellation and rejects pending calls on legacy stream loss', async () => {
  let stream!: ServerResponse
  const received: string[] = []
  const server = createServer((req, res) => {
    if (req.method === 'GET') {
      stream = res
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write('event:endpoint\r\ndata:/messages\r\n\r\n')
      return
    }
    let raw = ''
    req.on('data', chunk => { raw += chunk })
    req.on('end', () => {
      if (req.url !== '/messages') return res.writeHead(404).end()
      const { method, id, params } = JSON.parse(raw)
      received.push(method ?? 'reply ' + id)
      res.writeHead(202).end()
      const reply = (value: unknown) => 'data: ' + JSON.stringify({ id, result: value }) + '\n\n'
      if (method === 'initialize') stream.write(reply({ capabilities: {} }))
      if (method === 'tools/list') stream.write(reply({ tools: [{ name: 'echo' }] }))
      if (method === 'prompts/get') {
        stream.write('data: {"method":"notifications/progress"}\n\n' + reply({ messages: [] }))
      }
      if (method === 'notifications/cancelled') received.push('cancel ' + params.requestId)
      if (method === 'tools/call') stream.end()
      if (method === 'ping') stream.write('data: {"method":"ping","id":"from-server"}\n\n')
      if (id === 'from-server') stream.write('data: {"id":6,"result":{}}\n\n')
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const state = {
    config: { url: 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/stream', type: 'sse' },
    status: 'connecting', nextRequestId: 1, pendingRequests: new Map(), toolSchemas: new Map(),
  } as McpServerState
  const ctx = {
    servers: new Map([['s', state]]), appendLog: vi.fn(), handleServerMessage: vi.fn(),
    onUnexpectedDisconnect: vi.fn(), notifyChanged: vi.fn(), buildHttpHeaders: async () => ({}),
  } as unknown as TransportContext
  const owner = new AbortController()
  try {
    await connectSseLegacy(ctx, 's')
    expect(state.tools).toEqual(['echo'])
    state.status = 'connected'
    const call = sseJsonRpcRequest({ ...ctx, shutdownSignal: owner.signal }, 's', { id: 3, method: 'resources/read' })
    const cancelled = expect(call).rejects.toThrow(/cancel/i)
    await vi.waitFor(() => expect(received).toContain('resources/read'))
    owner.abort()
    await cancelled
    await vi.waitFor(() => expect(received).toContain('cancel 3'))
    await expect(sseJsonRpcRequest(ctx, 's', { id: 4, method: 'prompts/get' })).resolves.toEqual({ messages: [] })
    expect(ctx.handleServerMessage).toHaveBeenCalledOnce()
    ctx.handleServerMessage = (_, msg, send) => send({ jsonrpc: '2.0', id: msg.id, result: {} })
    const ping = sseJsonRpcRequest({ ...ctx, shutdownSignal: AbortSignal.timeout(1500) }, 's', { id: 6, method: 'ping' })
    await expect(ping).resolves.toEqual({})
    expect(received).toContain('reply from-server')
    await expect(sseJsonRpcRequest(ctx, 's', { id: 5, method: 'tools/call' })).rejects.toThrow(/stream closed/i)
    expect(state.pendingRequests.size).toBe(0)
    expect(ctx.onUnexpectedDisconnect).toHaveBeenCalledOnce()
  } finally {
    state.sseAbort?.abort()
    server.closeAllConnections()
    server.close()
  }
})
