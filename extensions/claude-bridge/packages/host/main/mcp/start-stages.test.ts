// The stages of a plugin MCP server start, against fixture servers that fail
// at each stage: the failing start names its stage and the real cause (missing
// module from stderr, exit code, refused revision, failed tool list, auth),
// never just "no tools"; the Bridge stages follow the server's frames.
import fs from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { McpServerState, TransportContext } from './transports/context'
import { exposedToolName } from './content-catalog'
import { beginStart, describeStages, endStart, forgetBridgeTab, noteBridgeCatalog, startFailure } from './start-stages'

vi.mock('./oauth-store', () => ({ loadTokens: () => null }))
const { connectStdio } = await import('./transports/stdio')
const { connectHttp } = await import('./transports/http')

const directories: string[] = []
const states: McpServerState[] = []
let server: Server | undefined
afterEach(() => new Promise<void>((resolve) => {
  for (const state of states.splice(0)) state.process?.kill()
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true })
  if (!server) return resolve()
  server.closeAllConnections()
  server.close(() => resolve())
  server = undefined
}))

// MODE: missing (stderr like Node's missing dependency, exit 1), exit (exit 3
// silently), old (answers a revision the client does not speak), tools (fails
// tools/list), empty (lists no tools), ok.
const SERVER = `
const mode = process.env.MODE
if (mode === 'missing') {
  process.stderr.write("Error: Cannot find module 'zod'\\nRequire stack:\\n- /plugin/server.js\\n")
  process.exit(1)
}
if (mode === 'exit') process.exit(3)
const rl = require('node:readline').createInterface({ input: process.stdin })
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n')
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') {
    const version = mode === 'old' ? '2023-01-01' : msg.params.protocolVersion
    return send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: version, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } } })
  }
  if (msg.method === 'tools/list') {
    if (mode === 'tools') return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'database is locked' } })
    return send({ jsonrpc: '2.0', id: msg.id, result: { tools: mode === 'empty' ? [] : [{ name: 'echo', inputSchema: { type: 'object' } }] } })
  }
  if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'unknown' } })
})
`

function harness(config: Record<string, unknown>) {
  const state = {
    config: { id: 's', name: 'fixture', enabled: true, sourceType: 'plugin', pluginName: 'sample', ...config },
    status: 'connecting', tools: [], toolSchemas: new Map(), resources: [], resourceTemplates: [], prompts: [],
    capabilities: {}, pendingRequests: new Map(), nextRequestId: 1, inputBuffer: '', testLog: [],
  } as unknown as McpServerState
  states.push(state)
  const logs: string[] = []
  const ctx = {
    servers: new Map([['s', state]]),
    appendLog: (_id: string, _level: string, message: string) => logs.push(message),
    notifyChanged: () => {},
    onToolsChanged: null,
    buildHttpHeaders: async () => ({}),
    handleServerMessage: (_id: string, msg: { id: number }) => {
      const pending = state.pendingRequests.get(msg.id)
      state.pendingRequests.delete(msg.id)
      pending?.resolve(msg)
    },
  } as unknown as TransportContext
  /** The manager's start: stages begun, the transport run, the end recorded. */
  const start = async (connect: (ctx: TransportContext, id: string) => Promise<void>) => {
    beginStart(state)
    try {
      await connect(ctx, 's')
      state.status = 'connected'
      return endStart(ctx, 's')
    } catch (error) {
      state.status = 'error'
      return endStart(ctx, 's', error)
    }
  }
  return { state, ctx, logs, start }
}

function stdio(mode: string) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-stages-'))
  directories.push(directory)
  const script = path.join(directory, 'server.cjs')
  fs.writeFileSync(script, SERVER)
  return harness({ type: 'stdio', command: process.execPath, args: [script], env: { MODE: mode } })
}

const stage = (state: McpServerState, name: string) => state.startStages!.find((item) => item.stage === name)!

describe('MCP server start stages', () => {
  it('a command that does not exist fails at spawn', async () => {
    const { state, start } = harness({ type: 'stdio', command: 'kamin-no-such-command-4711', args: [] })
    const shown = await start(connectStdio)
    expect(stage(state, 'spawn')).toMatchObject({ outcome: 'failed', failure: 'command-not-found' })
    expect(shown).toMatch(/^spawn failed: kamin-no-such-command-4711 was not found/)
  })

  it('a missing dependency fails at connect and names the module from stderr', async () => {
    const { state, logs, start } = stdio('missing')
    const shown = await start(connectStdio)
    expect(stage(state, 'spawn').outcome).toBe('ok')
    expect(stage(state, 'connect')).toMatchObject({ outcome: 'failed', failure: 'missing-module' })
    expect(shown).toContain("connect failed: Process exited early (code=1): Error: Cannot find module 'zod'")
    expect(logs.join('\n')).toContain('[stages] spawn ok — pid ')
  })

  it('a process that exits without a word fails at connect with its exit code', async () => {
    const { state, start } = stdio('exit')
    const shown = await start(connectStdio)
    expect(stage(state, 'connect')).toMatchObject({ outcome: 'failed', failure: 'exit' })
    expect(shown).toContain('code=3')
  })

  it('a revision the client does not speak fails at revision', async () => {
    const { state, start } = stdio('old')
    const shown = await start(connectStdio)
    expect(stage(state, 'connect').outcome).toBe('ok')
    expect(stage(state, 'revision')).toMatchObject({ outcome: 'failed', failure: 'revision' })
    expect(shown).toContain('answered protocol 2023-01-01')
  })

  it('a failing tool list fails at tools with the server error', async () => {
    const { state, start } = stdio('tools')
    const shown = await start(connectStdio)
    expect(stage(state, 'revision').outcome).toBe('ok')
    expect(stage(state, 'tools')).toMatchObject({ outcome: 'failed', failure: 'error' })
    expect(shown).toBe('tools failed: database is locked')
  })

  it('a server with no tools says so, and has nothing to register', async () => {
    const { state, start } = stdio('empty')
    expect(await start(connectStdio)).toBeUndefined()
    expect(stage(state, 'tools')).toMatchObject({ outcome: 'ok', detail: 'the server lists no tools' })
    expect(stage(state, 'register')).toMatchObject({ outcome: 'skipped', detail: 'no tools to register' })
  })

  it('an HTTP server that asks for authorization fails at connect as auth', async () => {
    server = createServer((_req, res) => { res.writeHead(401); res.end() })
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`
    const { state, start } = harness({ type: 'http', url })
    const shown = await start(connectHttp)
    expect(stage(state, 'spawn').outcome).toBe('skipped')
    expect(stage(state, 'connect')).toMatchObject({ outcome: 'failed', failure: 'auth' })
    expect(shown).toContain('connect failed: HTTP 401')
  })

  it('register and publish follow the Bridge server frames per session', async () => {
    const { state, ctx, start } = stdio('ok')
    await start(connectStdio)
    const echo = [exposedToolName(state, 'echo')]
    expect(stage(state, 'register')).toMatchObject({ outcome: 'running', detail: 'no Bridge session has started yet' })
    noteBridgeCatalog(ctx.servers, 'tab-1', 'sent', echo)
    expect(stage(state, 'register').detail).toBe('sent to 1 sessions; not confirmed by the Bridge server')
    noteBridgeCatalog(ctx.servers, 'tab-1', 'registered', echo)
    expect(stage(state, 'register')).toMatchObject({ outcome: 'ok' })
    expect(stage(state, 'publish')).toMatchObject({ outcome: 'running', detail: 'the engine has not listed the tools yet' })
    noteBridgeCatalog(ctx.servers, 'tab-1', 'published', echo)
    expect(stage(state, 'publish')).toMatchObject({ outcome: 'ok', detail: 'listed by the engine in 1 sessions' })
    expect(describeStages(state.startStages)).toContain('publish ok — listed by the engine in 1 sessions')
    forgetBridgeTab(ctx.servers, 'tab-1')
    // The verdict stays as last known; a closed session is no longer counted.
    expect(stage(state, 'register').outcome).toBe('running')
  })
})

describe('start failure causes', () => {
  const state = { config: { command: 'x' }, stderrTail: [] } as unknown as McpServerState
  it.each([
    [new Error('Connection timeout (90s)'), 'timeout'],
    [Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }), 'network'],
    [new Error('OAuth authorization required — please reconnect this server'), 'auth'],
    [new Error('HTTP 500: boom'), 'protocol'],
  ])('%s is %s', (error, failure) => {
    expect(startFailure(state, error, 'connect').failure).toBe(failure)
  })

  it('reads a Python missing module from stderr', () => {
    const python = { config: {}, stderrTail: ["ModuleNotFoundError: No module named 'mcp'"] } as unknown as McpServerState
    expect(startFailure(python, new Error('Process exited early (code=1)'), 'connect')).toEqual({
      failure: 'missing-module',
      detail: "Process exited early (code=1): ModuleNotFoundError: No module named 'mcp'",
    })
  })
})