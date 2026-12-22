// The stateless revision (2026-07-28) against fixture servers: the client probes
// server/discover, agrees the revision with no initialize, names it with its
// capabilities in every request's _meta and (HTTP) headers, answers
// input_required rounds, keeps only tools with valid x-mcp-header annotations,
// and falls back to initialize for handshake-era servers on stdio, including a
// silent one and one that dies on a request before initialize.
import fs from 'node:fs'
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MCP_CLIENT_STATELESS_OFFER } from '@kamin/bridge-contracts/mcp-revisions'
import type { McpServerState, TransportContext } from './context'
import { McpRevisionError } from './handshake'
import { mcpHeaderValue, mirroredParams } from './stateless'

vi.mock('../oauth-store', () => ({ loadTokens: () => null }))
const { connectHttp, callHttpTool } = await import('./http')
const { connectStdio, callStdioTool } = await import('./stdio')
const { dispatchRpcRequest } = await import('../connection-lifecycle')

const META = 'io.modelcontextprotocol/'
const TOOLS = [
  { name: 'echo', inputSchema: { type: 'object' }, outputSchema: { type: 'object', properties: { said: { type: 'string' } }, required: ['said'] } },
  { name: 'ünïcode', inputSchema: { type: 'object' } },
  { name: 'regional', inputSchema: { type: 'object', properties: { region: { type: 'string', 'x-mcp-header': 'Region' }, q: { type: 'string' } } } },
  { name: 'broken', inputSchema: { type: 'object', properties: { size: { type: 'number', 'x-mcp-header': 'Size' } } } },
]

let server: Server | undefined
const states: McpServerState[] = []
const directories: string[] = []
afterEach(() => new Promise<void>((resolve) => {
  for (const state of states.splice(0)) state.process?.kill()
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true })
  if (!server) return resolve()
  server.closeAllConnections()
  server.close(() => resolve())
  server = undefined
}))

interface Seen { method: string; headers: IncomingHttpHeaders; body: any }

function state(config: Record<string, unknown>): McpServerState {
  const created = {
    config: { id: 's', name: 'fixture', enabled: true, ...config },
    status: 'connecting', tools: [], toolSchemas: new Map(), resources: [], resourceTemplates: [], prompts: [],
    capabilities: {}, pendingRequests: new Map(), nextRequestId: 1, inputBuffer: '', testLog: [],
  } as unknown as McpServerState
  states.push(created)
  return created
}

function context(target: McpServerState, answer: (msg: any) => unknown = () => ({})) {
  const logs: string[] = []
  const ctx = {
    servers: new Map([['s', target]]),
    appendLog: (_id: string, _level: string, msg: string) => logs.push(msg),
    notifyChanged: () => {},
    onToolsChanged: null,
    buildHttpHeaders: async () => ({}),
    handleServerMessage: (_id: string, msg: any, reply: (response: Record<string, unknown>) => void) => {
      if (msg.method) return reply({ jsonrpc: '2.0', id: msg.id, result: answer(msg) })
      const pending = target.pendingRequests.get(msg.id)
      target.pendingRequests.delete(msg.id)
      pending?.resolve(msg)
    },
  } as unknown as TransportContext
  return { ctx, logs }
}

/** A stateless Streamable HTTP server that checks headers against the body as the revision requires. */
async function httpFixture(options: { supported?: string[]; rejectVersion?: boolean; askInput?: boolean; badOutput?: boolean } = {}) {
  const seen: Seen[] = []
  server = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      const body = JSON.parse(raw)
      seen.push({ method: body.method, headers: req.headers, body })
      const reply = (status: number, message: Record<string, unknown>) => {
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, ...message }))
      }
      const version = body.params?._meta?.[`${META}protocolVersion`]
      const supported = options.supported ?? [MCP_CLIENT_STATELESS_OFFER]
      if (body.method === 'initialize') return reply(400, { error: { code: -32601, message: `stateless only: ${supported.join(', ')}` } })
      if (req.headers['mcp-protocol-version'] !== version || req.headers['mcp-method'] !== body.method) {
        return reply(400, { error: { code: -32020, message: 'header mismatch' } })
      }
      if (options.rejectVersion || !supported.includes(version)) {
        return reply(400, { error: { code: -32022, message: 'Unsupported protocol version', data: { supported, requested: version } } })
      }
      const serverInfo = { [`${META}serverInfo`]: { name: 'stateless-fixture', version: '2' } }
      if (body.method === 'server/discover') {
        return reply(200, { result: { resultType: 'complete', supportedVersions: supported, capabilities: { tools: {} }, _meta: serverInfo, ttlMs: 0, cacheScope: 'private' } })
      }
      if (body.method === 'tools/list') return reply(200, { result: { resultType: 'complete', tools: TOOLS, ttlMs: 0, cacheScope: 'private' } })
      if (body.method === 'tools/call') {
        if (options.askInput && !body.params.inputResponses) {
          return reply(200, { result: { resultType: 'input_required', requestState: 'opaque-1', inputRequests: { who: { method: 'elicitation/create', params: { mode: 'form', message: 'Name?', requestedSchema: { type: 'object', properties: { name: { type: 'string' } } } } } } } })
        }
        const said = body.params.inputResponses?.who?.content?.name ?? body.params.name
        const structuredContent = options.badOutput ? { said: 7 } : { said }
        return reply(200, { result: { resultType: 'complete', content: [{ type: 'text', text: String(said) }], structuredContent } })
      }
      reply(200, { result: { resultType: 'complete' } })
    })
  })
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`
  return { seen, url }
}

describe('stateless MCP over Streamable HTTP', () => {
  it('agrees the revision by server/discover: no initialize, no session, every request names it', async () => {
    const { seen, url } = await httpFixture()
    const target = state({ type: 'http', url })
    const { ctx, logs } = context(target)
    await connectHttp(ctx, 's')
    expect(target.protocolVersion).toBe(MCP_CLIENT_STATELESS_OFFER)
    expect(logs.join('\n')).toContain(`server "stateless-fixture" v2, protocol ${MCP_CLIENT_STATELESS_OFFER} (stateless)`)
    expect(await callHttpTool(ctx, 's', 'echo', {})).toMatchObject({ structuredContent: { said: 'echo' } })
    // ping does not exist in this revision: the liveness request is server/discover.
    await dispatchRpcRequest(ctx, 's', 'ping', {})
    expect(seen.map((request) => request.method)).toEqual(['server/discover', 'tools/list', 'tools/call', 'server/discover'])
    for (const { headers, body } of seen) {
      expect(headers['mcp-session-id']).toBeUndefined()
      expect(headers['mcp-protocol-version']).toBe(MCP_CLIENT_STATELESS_OFFER)
      expect(body.params._meta).toMatchObject({
        [`${META}protocolVersion`]: MCP_CLIENT_STATELESS_OFFER,
        [`${META}clientCapabilities`]: { elicitation: {} },
        [`${META}clientInfo`]: { name: 'open-claude-bridge' },
      })
    }
  })

  it('names the target in Mcp-Name (base64 when not plain ASCII) and mirrors x-mcp-header arguments', async () => {
    const { seen, url } = await httpFixture()
    const target = state({ type: 'http', url })
    const { ctx, logs } = context(target)
    await connectHttp(ctx, 's')
    // The definition with an x-mcp-header on a number property is left out, with a reason.
    expect(target.tools).toEqual(['echo', 'ünïcode', 'regional'])
    expect(logs.join('\n')).toContain('tool "broken" left out')
    await callHttpTool(ctx, 's', 'ünïcode', {})
    await callHttpTool(ctx, 's', 'regional', { region: 'us-west1', q: 'x' })
    const [unicode, regional] = seen.filter((request) => request.method === 'tools/call')
    expect(unicode!.headers['mcp-name']).toBe(`=?base64?${Buffer.from('ünïcode').toString('base64')}?=`)
    expect(regional!.headers['mcp-name']).toBe('regional')
    expect(regional!.headers['mcp-param-region']).toBe('us-west1')
  })

  it('answers input_required: the elicitation is asked, then the call is retried with a new id and the exact requestState', async () => {
    const { seen, url } = await httpFixture({ askInput: true })
    const target = state({ type: 'http', url })
    const asked: any[] = []
    const { ctx } = context(target, (msg) => { asked.push(msg); return { action: 'accept', content: { name: 'Ada' } } })
    await connectHttp(ctx, 's')
    expect(await callHttpTool(ctx, 's', 'echo', {})).toMatchObject({ content: [{ text: 'Ada' }] })
    expect(asked).toMatchObject([{ method: 'elicitation/create', params: { message: 'Name?' } }])
    const [first, retry] = seen.filter((request) => request.method === 'tools/call')
    expect(retry!.body.id).not.toBe(first!.body.id)
    expect(retry!.body.params).toMatchObject({ requestState: 'opaque-1', inputResponses: { who: { action: 'accept', content: { name: 'Ada' } } } })
  })

  it('refuses structured content that breaks the tool output schema', async () => {
    const { url } = await httpFixture({ badOutput: true })
    const target = state({ type: 'http', url })
    const { ctx } = context(target)
    await connectHttp(ctx, 's')
    const result = await callHttpTool(ctx, 's', 'echo', {})
    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toContain('breaks its output schema: /said: expected string, got number')
  })

  it('a stateless server with no revision in common is a shown McpRevisionError naming both lists; initialize is never tried', async () => {
    const { seen, url } = await httpFixture({ supported: ['2099-01-01'] })
    const target = state({ type: 'http', url })
    const { ctx } = context(target)
    const failure = await connectHttp(ctx, 's').catch((error) => error)
    expect(failure).toBeInstanceOf(McpRevisionError)
    expect(failure.message).toContain('supports protocol 2099-01-01')
    expect(failure.message).toContain(`offered ${MCP_CLIENT_STATELESS_OFFER}`)
    expect(target.permanentFailure).toBe(failure.message)
    expect(seen.map((request) => request.method)).toEqual(['server/discover'])
  })

  it('a dual-era server whose stateless revisions differ gets initialize', async () => {
    const { url } = await httpFixture({ supported: ['2025-11-25'] })
    const target = state({ type: 'http', url })
    const { ctx, logs } = context(target)
    // This fixture refuses initialize, so the fallback shows as that refusal.
    await expect(connectHttp(ctx, 's')).rejects.toThrow('stateless only: 2025-11-25')
    expect(logs.join('\n')).toContain('using initialize')
    expect(target.protocolVersion).toBeUndefined()
  })
})

// A handshake-era (2024-11-05) HTTP server answers the unknown server/discover
// any way at all. Every such answer is "not stateless": the client falls back
// to initialize and the server works as before.
const LEGACY_ANSWERS = {
  'HTTP 500, text': (res: any) => { res.writeHead(500); res.end('Synthetic MCP fixture assertion failed') },
  'HTTP 400, text': (res: any) => { res.writeHead(400); res.end('Bad Request') },
  'HTTP 404, html': (res: any) => { res.writeHead(404, { 'content-type': 'text/html' }); res.end('<h1>Not Found</h1>') },
  'HTTP 405, empty': (res: any) => { res.writeHead(405); res.end() },
  'HTTP 200, not JSON': (res: any) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('ok') },
  'HTTP 200, empty event stream': (res: any) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end() },
  'JSON-RPC invalid request': (res: any, id: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid Request' } })) },
  'JSON-RPC not initialized': (res: any, id: unknown) => { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: 'Bad Request: Server not initialized' } })) },
  'stream closed': (res: any) => { res.socket.destroy() },
} as const

describe('a handshake-era HTTP server answering the probe its own way', () => {
  it.each(Object.keys(LEGACY_ANSWERS) as (keyof typeof LEGACY_ANSWERS)[])('%s: the client falls back to initialize', async (shape) => {
    const seen: string[] = []
    server = createServer((req, res) => {
      let raw = ''
      req.on('data', (chunk) => { raw += chunk })
      req.on('end', () => {
        if (!raw) { seen.push(req.method!); res.writeHead(405); return res.end() }
        const body = JSON.parse(raw)
        seen.push(body.method)
        if (body.method === 'server/discover') return LEGACY_ANSWERS[shape](res, body.id)
        if (body.id === undefined) { res.writeHead(202); return res.end() }
        const result = body.method === 'initialize'
          ? { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'legacy', version: '1' } }
          : body.method === 'tools/list' ? { tools: [{ name: 'echo', inputSchema: { type: 'object' } }] } : {}
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }))
      })
    })
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    const target = state({ type: 'http', url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp` })
    const { ctx, logs } = context(target)
    await connectHttp(ctx, 's')
    expect(target.protocolVersion).toBe('2024-11-05')
    expect(target.tools).toEqual(['echo'])
    // A lost event stream is sent once more before the client reads it as no answer.
    const probes = seen.indexOf('initialize')
    expect(seen.slice(0, probes)).toEqual(Array(probes).fill('server/discover'))
    expect(probes).toBeLessThanOrEqual(shape === 'HTTP 200, empty event stream' ? 2 : 1)
    expect(logs.join('\n')).toContain('using initialize')
  })
})

// stdio fixtures: MODE=stateless answers server/discover and tools; MODE=silent
// ignores requests before initialize; MODE=dies exits on one, as some
// handshake-era servers do.
const STDIO = `
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin })
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n')
let initialized = false
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  const mode = process.env.MODE
  if (mode === 'stateless') {
    const version = msg.params?._meta?.['io.modelcontextprotocol/protocolVersion']
    if (msg.method === 'server/discover') return send({ jsonrpc: '2.0', id: msg.id, result: { resultType: 'complete', supportedVersions: [version], capabilities: { tools: {} } } })
    if (msg.method === 'tools/list') return send({ jsonrpc: '2.0', id: msg.id, result: { resultType: 'complete', tools: [{ name: 'echo', inputSchema: { type: 'object' } }] } })
    if (msg.method === 'tools/call') return send({ jsonrpc: '2.0', id: msg.id, result: { resultType: 'complete', content: [{ type: 'text', text: version }] } })
    return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: msg.method } })
  }
  if (msg.method === 'initialize') {
    initialized = true
    return send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'legacy', version: '1' } } })
  }
  if (!initialized) {
    if (mode === 'dies') process.exit(1)
    return
  }
  if (msg.method === 'tools/list') send({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo', inputSchema: { type: 'object' } }] } })
  else if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'legacy' }] } })
})
`

function stdioState(mode: string) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-stateless-'))
  directories.push(directory)
  const script = path.join(directory, 'server.cjs')
  fs.writeFileSync(script, STDIO)
  return state({ type: 'stdio', command: process.execPath, args: [script], env: { MODE: mode } })
}

describe('stateless MCP over stdio, and the handshake fallback', () => {
  it('agrees the revision by server/discover and names it in every request', async () => {
    const target = stdioState('stateless')
    const { ctx } = context(target)
    await connectStdio(ctx, 's')
    expect(target.protocolVersion).toBe(MCP_CLIENT_STATELESS_OFFER)
    expect(await callStdioTool(ctx, 's', 'echo', {})).toMatchObject({ content: [{ text: MCP_CLIENT_STATELESS_OFFER }] })
  })

  it('reads a silent server as handshake-only after the probe wait, then initializes', async () => {
    const target = stdioState('silent')
    const { ctx, logs } = context(target)
    await connectStdio(ctx, 's')
    expect(target.protocolVersion).toBe('2025-11-25')
    expect(logs.join('\n')).toContain('server/discover: no answer; using initialize')
    expect(await callStdioTool(ctx, 's', 'echo', {})).toMatchObject({ content: [{ text: 'legacy' }] })
  }, 20_000)

  it('a server that dies on the probe fails that connect; the next connect skips the probe', async () => {
    const target = stdioState('dies')
    const { ctx } = context(target)
    await expect(connectStdio(ctx, 's')).rejects.toThrow()
    target.process = undefined
    await connectStdio(ctx, 's')
    expect(target.protocolVersion).toBe('2025-11-25')
  })
})

describe('stateless header helpers', () => {
  it('encodes unsafe values and the sentinel itself in base64', () => {
    expect(mcpHeaderValue('us-west1')).toBe('us-west1')
    expect(mcpHeaderValue(' padded ')).toBe(`=?base64?${Buffer.from(' padded ').toString('base64')}?=`)
    expect(mcpHeaderValue('=?base64?x?=')).toBe(`=?base64?${Buffer.from('=?base64?x?=').toString('base64')}?=`)
  })

  it('rejects x-mcp-header annotations the revision forbids', () => {
    expect(mirroredParams({ properties: { a: { type: 'string', 'x-mcp-header': 'A' }, b: { type: 'object', properties: { c: { type: 'integer', 'x-mcp-header': 'C' } } } } }))
      .toEqual({ params: [['A', ['a']], ['C', ['b', 'c']]] })
    expect(mirroredParams({ properties: { a: { type: 'string', 'x-mcp-header': 'A' }, b: { type: 'string', 'x-mcp-header': 'a' } } })).toHaveProperty('error')
    expect(mirroredParams({ properties: { a: { type: 'string', 'x-mcp-header': 'bad name' } } })).toHaveProperty('error')
    expect(mirroredParams({ properties: { list: { type: 'array', items: { type: 'string', 'x-mcp-header': 'Item' } } } })).toHaveProperty('error')
  })
})