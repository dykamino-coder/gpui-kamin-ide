import { afterEach, describe, expect, it, vi } from 'vitest'
import os from 'node:os'
import type { BrowserWindow } from '@kaminide/host-compat'
import type { ExternalMcpServerConfig } from '@kamin/bridge-host/shared/types'
import type { TransportContext } from '@kamin/bridge-host/main/mcp/transports/context'
import { executeTool, setExternalMcpManager } from './executor'
import { McpServerManager } from './manager'

// Keep operator files and real connector processes out of this lifecycle test.
vi.mock('vscode', () => ({}))
vi.mock('@kamin/bridge-host/main/mcp/state-persistence', () => ({
  getMcpStore: () => ({ get: () => [] }),
  loadToolSchemaCache: () => ({}),
  saveToolSchemaCache: vi.fn(),
}))
vi.mock('@kamin/bridge-host/main/mcp/oauth-store', () => ({ migrateLegacyStore: () => 0 }))
vi.mock('@kamin/bridge-host/main/mcp/discovery', () => ({
  discoverPluginConfigs: vi.fn(async () => []),
  discoverFromClaudeJsonAsync: vi.fn(async () => []),
  discoverProjectConfigs: vi.fn(async () => []),
  resolveEnvVars: (value: unknown) => value,
}))
vi.mock('@kamin/bridge-host/main/mcp/transports/stdio', async (importOriginal) => ({
  ...await importOriginal<typeof import('@kamin/bridge-host/main/mcp/transports/stdio')>(),
  connectStdio: vi.fn(),
}))

import { discoverFromClaudeJsonAsync } from '@kamin/bridge-host/main/mcp/discovery'
import { connectStdio } from '@kamin/bridge-host/main/mcp/transports/stdio'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
const config: ExternalMcpServerConfig = {
  id: 'fixture', name: 'fixture', type: 'stdio', command: 'never-spawn', enabled: true,
}
const managers: McpServerManager[] = []
function manager() {
  const send = vi.fn()
  const instance = new McpServerManager({ isDestroyed: () => false, webContents: { send } } as unknown as BrowserWindow)
  managers.push(instance)
  return { instance, send }
}
afterEach(() => { for (const instance of managers.splice(0)) instance.dispose(); vi.clearAllMocks() })

it('routes catalog calls to the negotiated SSE endpoint and cancels only the owner', async () => {
  const { instance } = manager()
  const pendingRequests = new Map()
  instance.servers.set('fixture', {
    config: { ...config, type: 'sse', url: 'http://fixture.invalid/stream' },
    status: 'connected', nextRequestId: 1, sseMessageEndpoint: 'http://fixture.invalid/messages',
    pendingRequests, resources: [{ uri: 'example:item', name: 'item' }], resourceTemplates: [],
    prompts: [{ name: 'info' }], tools: [], toolSchemas: new Map(), capabilities: {}, inputBuffer: '', testLog: [],
  })
  const calls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (url === 'data:,') return new Response()
    const body = JSON.parse(String(init.body))
    calls.push(url + ' ' + body.method)
    if (url.endsWith('/stream')) return new Response(null, { status: 405 })
    return new Response(null, { status: 202 })
  }))
  const owner = new AbortController()
  setExternalMcpManager(instance)
  try {
    const { resources, prompts } = instance.getExternalContentCatalog()
    const read = executeTool('__bridge_mcp_resource_read', { uri: resources[0]!.uri }, { signal: owner.signal })
    const prompt = executeTool('__bridge_mcp_prompt_get', { name: prompts[0]!.name })
    await vi.waitFor(() => expect(calls).toHaveLength(2))
    expect(calls).toEqual(['http://fixture.invalid/messages resources/read', 'http://fixture.invalid/messages prompts/get'])
    owner.abort()
    expect(pendingRequests.has(1)).toBe(false)
    expect((await read).isError).toBe(true)
    pendingRequests.get(2).resolve({ messages: [] })
    expect(await prompt).toEqual({ messages: [] })
    expect(pendingRequests.size).toBe(0)
    await vi.waitFor(() => expect(calls[2]).toBe('http://fixture.invalid/messages notifications/cancelled'))
  } finally {
    setExternalMcpManager(null)
    vi.unstubAllGlobals()
  }
})

describe('MCP manager final shutdown', () => {
  it('ignores discovery that finishes after disposal and cannot reinitialize', async () => {
    const discovery = deferred<ExternalMcpServerConfig[]>()
    const entered = deferred<void>()
    vi.mocked(discoverFromClaudeJsonAsync).mockImplementationOnce(() => {
      entered.resolve()
      return discovery.promise
    })
    const { instance, send } = manager()
    const pending = instance.initAll()
    await entered.promise
    instance.dispose()
    instance.dispose()
    discovery.resolve([config])
    await pending
    await instance.initAll()
    expect(instance.getServers()).toEqual([])
    expect(connectStdio).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it('tears down a transport acquired after disposal without publishing or reconnecting', async () => {
    vi.mocked(discoverFromClaudeJsonAsync).mockResolvedValueOnce([config])
    const connecting = deferred<void>()
    const entered = deferred<TransportContext>()
    const kill = vi.fn()
    vi.mocked(connectStdio).mockImplementationOnce(async (context, id) => {
      entered.resolve(context)
      await connecting.promise
      context.servers.get(id)!.process = { kill } as never
    })
    const { instance, send } = manager()
    const changed = vi.fn()
    instance.onToolsChanged = changed
    const pending = instance.initAll()
    const context = await entered.promise
    instance.dispose()
    send.mockClear()
    connecting.resolve()
    await pending
    context.onUnexpectedDisconnect?.('fixture', 'late exit')
    await instance.initAll()
    expect(kill).toHaveBeenCalledOnce()
    expect(instance.getServers()[0].status).toBe('disconnected')
    expect(instance.servers.get('fixture')!.reconnectTimer).toBeUndefined()
    expect(connectStdio).toHaveBeenCalledOnce()
    expect(changed).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })
})

it('keeps a permanent startup diagnosis and retries only on explicit Test or changed config', async () => {
  const installed = { ...config, autoDiscovered: true }
  vi.mocked(discoverFromClaudeJsonAsync).mockResolvedValue([installed])
  vi.mocked(connectStdio).mockImplementation(async (context, id) => {
    context.servers.get(id)!.permanentFailure = 'MODULE_NOT_FOUND: missing fixture dependency'
    throw new Error('Process exited early (code=1)')
  })
  const { instance } = manager()
  await instance.initAll()
  expect(instance.getServers()[0]?.error).toContain('missing fixture dependency')
  await instance.initAll()
  expect(connectStdio).toHaveBeenCalledTimes(1)
  expect(instance.getServers()[0]?.error).toContain('missing fixture dependency')
  expect((await instance.testServer(installed.id)).error).toContain('missing fixture dependency')
  expect(connectStdio).toHaveBeenCalledTimes(2)
  vi.mocked(discoverFromClaudeJsonAsync).mockResolvedValue([{ ...installed, command: 'changed' }])
  await instance.initAll()
  expect(connectStdio).toHaveBeenCalledTimes(3)
})

it.each([false, true])('ignores a late handshake failure after disconnect (re-enable: %s)', async reenable => {
  const { instance } = manager()
  const started = deferred<void>()
  const finish = deferred<void>()
  vi.mocked(discoverFromClaudeJsonAsync).mockResolvedValue([{ ...config, autoDiscovered: true }])
  vi.mocked(connectStdio).mockImplementationOnce(async () => {
    started.resolve()
    await finish.promise
    throw new Error('retired connection')
  })
  if (reenable) vi.mocked(connectStdio).mockResolvedValueOnce(undefined)
  const pending = instance.initAll()
  await started.promise
  await instance.toggleServer(config.id, false)
  const next = reenable ? instance.toggleServer(config.id, true) : undefined
  finish.resolve()
  await Promise.all([pending, next])
  const state = instance.servers.get(config.id)
  expect(state?.status).toBe(reenable ? 'connected' : 'disconnected')
  expect(state?.error).toBeUndefined()
  expect(connectStdio).toHaveBeenCalledTimes(reenable ? 2 : 1)
})

it('tests the live peer without replacing it, even when the peer rejects a ping', async () => {
  const transport = await vi.importActual<typeof import('@kamin/bridge-host/main/mcp/transports/stdio')>('@kamin/bridge-host/main/mcp/transports/stdio')
  vi.mocked(connectStdio).mockImplementation(transport.connectStdio)
  const script = `
    let pings = 0
    process.on('SIGTERM', () => {})
    // Keep the process alive even when its input stream ends.
    setInterval(() => {}, 5000)
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method } = JSON.parse(line)
      if (id === undefined) return
      const reply = method === 'ping' && ++pings === 2
        ? { error: { code: -32603, message: 'probe rejected' } }
        : { result: method === 'tools/list' ? { tools: [{ name: 'echo' }] } : { capabilities: {} } }
      console.log(JSON.stringify({ jsonrpc: '2.0', id, ...reply }))
    })
  `
  vi.mocked(discoverFromClaudeJsonAsync).mockResolvedValue([{ ...config, autoDiscovered: true,
    workingDirectory: os.tmpdir(), command: process.execPath, args: ['-e', script] }])
  const { instance } = manager()
  await instance.initAll()
  const peer = instance.servers.get(config.id)?.process
  if (!peer) throw new Error('Missing stdio peer')
  try {
    expect(await instance.testServer(config.id)).toMatchObject({ ok: true, tools: ['echo'] })
    expect(await instance.testServer(config.id)).toMatchObject({ ok: false, error: expect.stringContaining('probe rejected') })
    await instance.toggleServer(config.id, true)
    expect(instance.servers.get(config.id)?.process).toBe(peer)
    expect(connectStdio).toHaveBeenCalledOnce()
    instance.dispose()
    await vi.waitFor(() => expect(peer.exitCode !== null || peer.signalCode !== null).toBe(true), { timeout: 2500 })
  } finally {
    if (peer.exitCode === null && peer.signalCode === null) peer.kill('SIGKILL')
  }
})

it('reports the missing dependency from a real stdio process after an unchanged rescan', async () => {
  const transport = await vi.importActual<typeof import('@kamin/bridge-host/main/mcp/transports/stdio')>('@kamin/bridge-host/main/mcp/transports/stdio')
  vi.mocked(connectStdio).mockImplementation(transport.connectStdio)
  const fixture = { ...config, autoDiscovered: true, workingDirectory: os.tmpdir(),
    command: process.execPath, args: ['-e', "require('missing-synthetic-bridge-dependency')"] }
  vi.mocked(discoverFromClaudeJsonAsync).mockResolvedValue([fixture])
  const { instance } = manager()
  await instance.initAll()
  expect(instance.getServers()[0]?.error).toContain('missing-synthetic-bridge-dependency')
  await instance.initAll()
  expect(connectStdio).toHaveBeenCalledTimes(1)
  expect(instance.getServers()[0]?.status).toBe('error')
})

it('waits a minute after a stderr flood and recovers without a manual restart', async () => {
  vi.useFakeTimers()
  vi.mocked(discoverFromClaudeJsonAsync).mockResolvedValue([{ ...config, autoDiscovered: true }])
  vi.mocked(connectStdio).mockImplementationOnce(async (context, id) => {
    context.onUnexpectedDisconnect?.(id, 'killed', 'stderr-flood')
    throw new Error('Circuit breaker')
  }).mockResolvedValueOnce(undefined)
  const { instance } = manager()
  try {
    await instance.initAll()
    await vi.advanceTimersByTimeAsync(59_999)
    expect(connectStdio).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    expect(connectStdio).toHaveBeenCalledTimes(2)
    expect(instance.getServers()[0]?.status).toBe('connected')
  } finally { vi.useRealTimers() }
})

it('exhausts ordinary exit retries with bounded backoff and leaves the server idle', async () => {
  vi.useFakeTimers()
  const fixture = { ...config, autoDiscovered: true }
  vi.mocked(discoverFromClaudeJsonAsync).mockResolvedValue([fixture])
  vi.mocked(connectStdio).mockImplementation(async (context, id) => {
    context.onUnexpectedDisconnect?.(id, 'process exited code=1')
    throw new Error('Process exited early (code=1)')
  })
  const { instance } = manager()
  try {
    await instance.initAll()
    await vi.advanceTimersByTimeAsync(1999)
    expect(connectStdio).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(connectStdio).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    const attempts = vi.mocked(connectStdio).mock.calls.length
    expect(attempts).toBe(11)
    expect(instance.getServers()[0]?.error).toContain('gave up after 10 attempts')
    await instance.initAll()
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(connectStdio).toHaveBeenCalledTimes(attempts)
    expect(instance.getServers()[0]?.status).toBe('error')
  } finally { vi.useRealTimers() }
})
