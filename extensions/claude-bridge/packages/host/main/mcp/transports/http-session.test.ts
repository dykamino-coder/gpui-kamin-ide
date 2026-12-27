// Streamable HTTP obligations of the negotiated revision, against one local
// fixture server per revision: the session the server assigns is sent back
// (2025-03-26), every request after initialize names the revision (2025-06-18),
// a session the server ended is replaced by a new initialize, and a 2025-03-26
// batch of server messages is read member by member, and a session the client
// no longer needs is ended with DELETE. The fixture is a handshake-era server:
// it refuses the stateless probe as the TypeScript SDK does before initialize.
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MCP_HANDSHAKE_REVISIONS, mcpRevisionAtLeast, type McpHandshakeRevision } from '@kamin/bridge-contracts/mcp-revisions'
import type { McpServerState, TransportContext } from './context'

vi.mock('../oauth-store', () => ({ loadTokens: () => null }))
const { connectHttp, callHttpTool } = await import('./http')
const { teardownServer } = await import('../connection-lifecycle')

it('explains a host refusal without echoing the response body', async () => {
  const { httpFailure } = await import('./http-session')
  const answer = new Response('Invalid Host header: private.example', { status: 421 })
  await expect(httpFailure({} as McpServerState, answer)).rejects.toMatchObject({
    status: 421, message: expect.stringMatching(/^HTTP 421: Invalid Host header.*reverse proxy\.$/),
  })
})

let server: Server | undefined
afterEach(() => new Promise<void>((resolve) => {
  if (!server) return resolve()
  server.closeAllConnections()
  server.close(() => resolve())
}))

interface Seen { method: string; headers: IncomingHttpHeaders }

async function fixture(revision: McpHandshakeRevision, options: { expireOnce?: boolean; batch?: boolean; poll?: boolean; json?: 'batch' | 'other' | 'late' | 'no-id'; nullError?: 'json' | 'sse'; ack?: 200 | 204 } = {}) {
  const seen: Seen[] = []
  let sessions = 0
  let expired = false
  let held: unknown
  server = createServer((req, res) => {
    if (req.method === 'DELETE') {
      seen.push({ method: 'DELETE', headers: req.headers })
      res.writeHead(200)
      return res.end()
    }
    if (req.method === 'GET') {
      seen.push({ method: 'GET', headers: req.headers })
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      return res.end(req.headers['last-event-id'] === 'e1' ? `id: e2\ndata: ${JSON.stringify(held)}\n\n` : '')
    }
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      const body = JSON.parse(raw)
      seen.push({ method: body.method, headers: req.headers })
      const sessionful = revision >= '2025-03-26'
      if (body.method === 'server/discover') {
        res.writeHead(400, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Bad Request: Server not initialized' } }))
      }
      if (body.method === 'initialize') {
        sessions++
        res.writeHead(200, { 'content-type': 'application/json', ...(sessionful ? { 'mcp-session-id': `session-${sessions}` } : {}) })
        return res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: revision, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } } }))
      }
      if (sessionful && req.headers['mcp-session-id'] !== `session-${sessions}`) {
        res.writeHead(400)
        return res.end('missing session')
      }
      if (options.expireOnce && !expired && body.method === 'tools/call') {
        expired = true
        res.writeHead(404)
        return res.end()
      }
      if (body.id === undefined) {
        res.writeHead(options.ack ?? 202)
        return res.end()
      }
      if (body.method === 'tools/list') {
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'echo', inputSchema: { type: 'object' } }] } }))
      }
      const reply = { jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: 'done' }] } }
      const notice = { jsonrpc: '2.0', method: 'notifications/message', params: { level: 'info', data: 'x' } }
      if (options.json && options.json !== 'late') res.setHeader('content-type', 'application/json')
      if (options.json === 'batch') return res.end(JSON.stringify([notice, reply]))
      if (options.nullError) {
        const error = JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Cannot parse call' } })
        if (options.nullError === 'json') return res.writeHead(200, { 'content-type': 'application/json' }).end(error)
        return res.writeHead(200, { 'content-type': 'text/event-stream' }).end('data: ' + error + '\n\n')
      }
      if (options.json === 'no-id') return res.end(JSON.stringify({ ...reply, id: null }))
      if (options.json === 'other') return res.end(JSON.stringify({ ...reply, id: body.id + 1 }))
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      if (options.json === 'late') return res.end('data: ' + JSON.stringify([reply, notice]) + '\n\n')
      if (options.poll && body.method === 'tools/call') {
        // 2025-11-25: prime with an event id, ask for a short retry, close before the reply.
        held = reply
        return res.end('id: e1\nretry: 10\ndata: \n\n')
      }
      const frame = options.batch ? [notice, reply] : reply
      res.end(`data: ${JSON.stringify(frame)}\n\n`)
    })
  })
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`
  const state = {
    config: { id: 'remote', name: 'fixture', type: 'http', url, enabled: true },
    status: 'connecting', tools: [], toolSchemas: new Map(), resources: [], resourceTemplates: [], prompts: [],
    capabilities: {}, pendingRequests: new Map(), nextRequestId: 1, inputBuffer: '', testLog: [],
  } as unknown as McpServerState
  const notifications: string[] = []
  const ctx = {
    servers: new Map([['remote', state]]),
    appendLog: () => {},
    notifyChanged: () => {},
    onToolsChanged: null,
    buildHttpHeaders: async () => ({}),
    handleServerMessage: (_id: string, msg: { method?: string }) => { if (msg.method) notifications.push(msg.method) },
  } as unknown as TransportContext
  return { ctx, state, seen, notifications }
}

describe('Streamable HTTP per negotiated revision', () => {
  it.each(MCP_HANDSHAKE_REVISIONS)('speaks %s: session id and revision header as that revision requires', async (revision) => {
    const { ctx, state, seen } = await fixture(revision)
    await connectHttp(ctx, 'remote')
    expect(await callHttpTool(ctx, 'remote', 'echo', {})).toMatchObject({ content: [{ text: 'done' }] })
    expect(state.protocolVersion).toBe(revision)
    // The stateless probe comes first, once; the handshake follows it.
    expect(seen.map((request) => request.method).slice(0, 2)).toEqual(['server/discover', 'initialize'])
    const later = seen.slice(2)
    expect(later.length).toBeGreaterThanOrEqual(3)
    for (const request of later) {
      expect(request.headers['mcp-protocol-version']).toBe(mcpRevisionAtLeast(revision, '2025-06-18') ? revision : undefined)
    }
    expect(seen[1]!.headers['mcp-protocol-version']).toBeUndefined()
  })

  it('initializes a new session when the server ended the old one (404), then sends the call once more', async () => {
    const { ctx, seen } = await fixture('2025-11-25', { expireOnce: true })
    await connectHttp(ctx, 'remote')
    expect(await callHttpTool(ctx, 'remote', 'echo', {})).toMatchObject({ content: [{ text: 'done' }] })
    expect(seen.filter((request) => request.method === 'initialize')).toHaveLength(2)
    // The handshake-only verdict is kept: the new session does not probe again.
    expect(seen.filter((request) => request.method === 'server/discover')).toHaveLength(1)
    expect(seen.at(-1)!.headers['mcp-session-id']).toBe('session-2')
  })

  it('reads a 2025-03-26 batch in the event stream member by member', async () => {
    const { ctx, notifications } = await fixture('2025-03-26', { batch: true })
    await connectHttp(ctx, 'remote')
    expect(await callHttpTool(ctx, 'remote', 'echo', {})).toMatchObject({ content: [{ text: 'done' }] })
    expect(notifications).toContain('notifications/message')
  })

  it('resumes a 2025-11-25 event stream the server closed before the reply, from the last event id', async () => {
    const { ctx, seen } = await fixture('2025-11-25', { poll: true })
    await connectHttp(ctx, 'remote')
    expect(await callHttpTool(ctx, 'remote', 'echo', {})).toMatchObject({ content: [{ text: 'done' }] })
    const resume = seen.find((request) => request.method === 'GET')!
    expect(resume.headers['last-event-id']).toBe('e1')
    expect(resume.headers['mcp-session-id']).toBe('session-1')
    expect(resume.headers['mcp-protocol-version']).toBe('2025-11-25')
  })

  it.each(['2025-03-26', '2025-11-25'] as const)('ends a %s session with DELETE on disconnect, with its session id and auth', async (revision) => {
    const { ctx, state, seen } = await fixture(revision)
    ctx.buildHttpHeaders = async () => ({ Authorization: 'Bearer fixture' })
    await connectHttp(ctx, 'remote')
    teardownServer(state)
    await vi.waitFor(() => expect(seen.some((request) => request.method === 'DELETE')).toBe(true))
    const end = seen.find((request) => request.method === 'DELETE')!
    expect(end.headers['mcp-session-id']).toBe('session-1')
    expect(end.headers.authorization).toBe('Bearer fixture')
    expect(end.headers['mcp-protocol-version']).toBe(revision === '2025-11-25' ? revision : undefined)
    expect(state.httpSessionId).toBeUndefined()
  })

  it('sends no DELETE for a 2024-11-05 server, which has no session', async () => {
    const { ctx, state, seen } = await fixture('2024-11-05')
    await connectHttp(ctx, 'remote')
    teardownServer(state)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(seen.some((request) => request.method === 'DELETE')).toBe(false)
  })
})

it.each(['batch', 'late'] as const)('reads the whole %s frame including notices after the reply', async json => {
  const { ctx, notifications } = await fixture('2025-03-26', { json })
  await connectHttp(ctx, 'remote')
  expect(await callHttpTool(ctx, 'remote', 'echo', {})).toMatchObject({ content: [{ text: 'done' }] })
  expect(notifications).toEqual(['notifications/message'])
})

it.each(['other', 'no-id'] as const)('rejects a successful JSON reply with %s id', async json => {
  const { ctx } = await fixture('2025-11-25', { json })
  await connectHttp(ctx, 'remote')
  await expect(callHttpTool(ctx, 'remote', 'echo', {})).rejects.toThrow(/matching reply/i)
})

it.each(['json', 'sse'] as const)('reports a null-id %s error from the single POST', async nullError => {
  const { ctx } = await fixture('2025-11-25', { nullError })
  await connectHttp(ctx, 'remote')
  expect(await callHttpTool(ctx, 'remote', 'echo', {})).toMatchObject({
    isError: true, content: [{ text: 'Error: Cannot parse call' }],
  })
})

it.each([200, 204] as const)('accepts an empty HTTP %i response to initialized', async ack => {
  const { ctx, state } = await fixture('2025-11-25', { ack })
  await connectHttp(ctx, 'remote')
  expect(state.tools).toEqual(['echo'])
})
