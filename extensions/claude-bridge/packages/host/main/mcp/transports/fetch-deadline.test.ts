import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TransportContext } from './context'
import { fetchDeadline } from './fetch-deadline'
import { MCP_REQUEST_TIMEOUT_MS, MCP_TOOL_CALL_IDLE_TIMEOUT_MS, MCP_TOOL_CALL_MAX_TIMEOUT_MS } from './request-deadline'

// Scaled deadlines so a real local server can answer "late" in milliseconds:
// tool calls 1.5 s total / 400 ms idle, service requests 250 ms.
vi.mock('./request-deadline', async (original) => ({
  ...await original<typeof import('./request-deadline')>(),
  mcpRequestDeadline: (method: string) => method === 'tools/call'
    ? { idleMs: 400, maxMs: 1_500 }
    : { idleMs: 250, maxMs: 250 },
}))
vi.mock('../oauth-store', () => ({ loadTokens: () => null }))

const { callHttpTool, httpJsonRpcAuth } = await import('./http')

const UNDICI_DEFAULT_TIMEOUT_MS = 300_000
let server: Server | undefined
afterEach(() => new Promise<void>((resolve) => {
  vi.restoreAllMocks()
  if (!server) return resolve()
  server.closeAllConnections()
  server.close(() => resolve())
}))

type Responder = (body: any, res: import('node:http').ServerResponse) => void
async function mcpServer(respond: Responder): Promise<TransportContext> {
  server = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => respond(JSON.parse(raw), res))
  })
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`
  return {
    servers: new Map([['remote', { config: { url }, nextRequestId: 1 }]]),
    buildHttpHeaders: async () => ({}),
    handleServerMessage: () => {},
  } as unknown as TransportContext
}

const json = (res: import('node:http').ServerResponse, body: unknown) => {
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

describe('Streamable HTTP request deadlines', () => {
  it('lifts tool calls above fetch\'s own 300 s limits and keeps service requests at 120 s', () => {
    expect(fetchDeadline('tools/call')).toEqual({ headersMs: 1_500, bodyMs: 400 }) // scaled by the mock
    expect(MCP_TOOL_CALL_MAX_TIMEOUT_MS).toBeGreaterThan(UNDICI_DEFAULT_TIMEOUT_MS)
    expect(MCP_TOOL_CALL_IDLE_TIMEOUT_MS).toBeGreaterThan(UNDICI_DEFAULT_TIMEOUT_MS)
    expect(MCP_REQUEST_TIMEOUT_MS).toBe(120_000)
  })

  it('uses the tool deadline for a JSON result', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const ctx = await mcpServer((body, res) =>
      json(res, { jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: 'star' }] } }))
    await expect(callHttpTool(ctx, 'remote', 'choose_icon', {}))
      .resolves.toEqual({ content: [{ type: 'text', text: 'star' }] })
    expect(timeout).toHaveBeenCalledWith(1_500)
  })

  it('applies the short header deadline to a service request', async () => {
    const ctx = await mcpServer(() => {})
    await expect(httpJsonRpcAuth(ctx, 'remote', { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }))
      .rejects.toThrow(/Headers Timeout|timeout/i)
  })

  it('keeps an SSE tool reply alive while progress events stream, within the total cap', async () => {
    let next!: () => void
    const ctx = await mcpServer((body, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      let progress = 0
      next = () => {
        progress += 1
        res.write(`data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: body.params._meta.progressToken, progress } })}\n\n`)
        if (progress === 4) {
          res.end(`data: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [] } })}\n\n`)
        }
      }
      next()
    })
    const progress = vi.fn(() => { if (progress.mock.calls.length < 4) next() })
    ctx.onProgress = progress
    await expect(callHttpTool(ctx, 'remote', 'choose_icon', {})).resolves.toEqual({ content: [] })
    expect(progress).toHaveBeenCalledTimes(4)
  })


  it('delivers progress before EOF and returns the matching reply without waiting for close', async () => {
    const ctx = await mcpServer((body, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('data:{"method":"notifications/progress","params":{"progress":1,"progressToken":1}}\r\n\r\n')
      res.write('data: {"id":9,"result":"other"}\n\ndata: {"method":"ping","id":' + body.id + '}\n\n')
      res.write('data: {"id":' + body.id + ',\r\ndata: "result":{"content":[{"type":"text","text":"✓"}]}}\r\n\r\n')
    })
    const progress = vi.fn()
    ctx.onProgress = progress
    const seen: string[] = []
    ctx.handleServerMessage = (_id, msg) => { if (msg.method) seen.push(msg.method) }
    const result = await callHttpTool(ctx, 'remote', 'fixture', {})
    expect(result.content[0]?.text).toBe('✓')
    expect(progress.mock.calls).toEqual([[]])
    expect(seen).toEqual(['notifications/progress', 'ping'])
  })

  it('answers a server request over POST before the tool can return', async () => {
    let stream!: import('node:http').ServerResponse
    let response
    const ctx = await mcpServer((body, res) => {
      if (body.method) {
        stream = res
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write('data: {"jsonrpc":"2.0","method":"ping","id":"server"}\n\n')
      } else {
        response = body
        res.writeHead(202).end()
        stream.end('data: {"id":1,"result":{"content":[]}}\n\n')
      }
    })
    ctx.handleServerMessage = (_, msg, reply) => reply({ jsonrpc: '2.0', id: msg.id, result: {} })
    await expect(callHttpTool(ctx, 'remote', 'fixture', {})).resolves.toEqual({ content: [] })
    expect(response).toEqual({ jsonrpc: '2.0', id: 'server', result: {} })
  })

  it('refuses a closed event stream with no matching reply', async () => {
    const ctx = await mcpServer((_body, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end('data: {"id":42,"result":{}}\n\n')
    })
    await expect(callHttpTool(ctx, 'remote', 'fixture', {})).rejects.toThrow(/reply/i)
  })

  it('marks a JSON-RPC error as a failed tool result', async () => {
    const ctx = await mcpServer((body, res) => json(res, { id: body.id, error: { code: -1, message: 'failed' } }))
    expect(await callHttpTool(ctx, 'remote', 'fixture', {})).toMatchObject({ isError: true })
  })

  it('stops an SSE tool reply that falls silent past the idle deadline', async () => {
    // Isolate the dispatcher's idle timeout from the independent total cap.
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(new AbortController().signal)
    const ctx = await mcpServer((_body, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(': started\n\n')
    })
    await expect(callHttpTool(ctx, 'remote', 'choose_icon', {})).rejects.toMatchObject({
      cause: { code: 'UND_ERR_BODY_TIMEOUT' },
    })
  })

  it('stops an SSE tool reply at the total cap even while progress keeps arriving', async () => {
    const cap = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(cap.signal)
    const ctx = await mcpServer((body, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ method: 'notifications/progress', params: {
        progressToken: body.params._meta.progressToken, progress: 1,
      } })}\n\n`)
    })
    ctx.onProgress = () => cap.abort(new DOMException('Total timeout', 'TimeoutError'))
    await expect(callHttpTool(ctx, 'remote', 'choose_icon', {})).rejects.toThrow(/abort|timeout/i)
    expect(timeout).toHaveBeenCalledWith(1_500)
  })
})
