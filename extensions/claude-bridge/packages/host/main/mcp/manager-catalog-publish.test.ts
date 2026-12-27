import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from '@kaminide/host-compat'
import type { ExternalMcpServerConfig } from '../../shared/types'
import { McpServerManager } from './manager'

// INC-2026-0042 (b): cache-only catalog changes must reach onToolsChanged, the
// callback BridgeHost uses to send `mcp:register-external-tools` to live tabs.
const dormant: ExternalMcpServerConfig = {
  id: 'dormant', name: 'dormant', type: 'stdio', command: 'never-spawn', enabled: true,
  autoDiscovered: true, sourceType: 'plugin', pluginName: 'fixture-plugin',
}
const cold: ExternalMcpServerConfig = { ...dormant, id: 'cold', name: 'cold', command: 'cold-spawn' }
const fingerprint = (c: ExternalMcpServerConfig) =>
  JSON.stringify([c.type, c.command ?? null, c.args ?? null, null, null, null, null])
const cachedTool = { name: 'lookup', description: 'cached lookup', inputSchema: { type: 'object', properties: {} } }

const hoisted = vi.hoisted(() => ({ cache: {} as Record<string, unknown> }))
vi.mock('vscode', () => ({}))
vi.mock('./state-persistence', () => ({
  getMcpStore: () => ({ get: () => [], set: () => {} }),
  loadToolSchemaCache: () => hoisted.cache,
  saveToolSchemaCache: vi.fn(),
  toolSchemaKey: (fingerprint: string) => fingerprint,
}))
vi.mock('./own-connectors', () => ({ saveConnector: vi.fn(), removeConnector: vi.fn(), addConnector: vi.fn(), migrateLegacyConnectors: vi.fn(), isOwnConnector: () => true }))
vi.mock('./switched-off', () => ({ SwitchedOff: class { has() { return false } set() {} forget() {} } }))
vi.mock('./oauth-store', () => ({ migrateLegacyStore: () => 0, deleteTokens: vi.fn(), loadTokens: () => null }))
vi.mock('../hooks/emit-bridge-event', () => ({ emitBridgeHookEvent: vi.fn() }))
vi.mock('./discovery', () => ({
  discoverPluginConfigs: vi.fn(async () => []),
  discoverOwnConnectors: vi.fn(async () => []),
  resolveEnvVars: (value: unknown) => value,
}))
vi.mock('./transports/stdio', () => ({ connectStdio: vi.fn(), callStdioTool: vi.fn(), stdioWorkingDirectory: () => '/fixture' }))

import { discoverPluginConfigs } from './discovery'
import { connectStdio, callStdioTool } from './transports/stdio'

const managers: McpServerManager[] = []
function manager() {
  const instance = new McpServerManager({ isDestroyed: () => false, webContents: { send: vi.fn() } } as unknown as BrowserWindow)
  managers.push(instance)
  const published = vi.fn(() => instance.getExternalToolSchemas().map(t => `${t.name}:${t.description}`))
  instance.onToolsChanged = published
  return { instance, published }
}
const lastCatalog = (spy: ReturnType<typeof manager>['published']) => spy.mock.results.at(-1)?.value

beforeEach(() => {
  vi.useFakeTimers()
  hoisted.cache = { [fingerprint(dormant)]: [{ ...cachedTool }] }
})
afterEach(() => {
  for (const instance of managers.splice(0)) instance.dispose()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('MCP catalog publication after cache-only changes', () => {
  it('cancels one cold tool call without stopping the shared connection', async () => {
    vi.mocked(discoverPluginConfigs).mockResolvedValue([{ ...dormant }])
    const { instance } = manager()
    await instance.initAll()
    const name = instance.getExternalToolSchemas()[0]!.name
    let release!: () => void
    const ready = new Promise<void>(resolve => { release = resolve })
    vi.mocked(connectStdio).mockImplementationOnce(async (ctx, id) => {
      await ready
      const state = ctx.servers.get(id)!
      state.tools = ['lookup']
      state.status = 'connected'
    })
    const controller = new AbortController()
    const reason = new Error('stopped by caller')
    const stopped = vi.fn()
    const first = instance.callTool(name, {}, controller.signal).catch(stopped)
    const second = instance.callTool(name, { keep: true })
    controller.abort(reason)
    await vi.advanceTimersByTimeAsync(0)
    const cancelledBeforeReady = stopped.mock.calls[0]?.[0]
    release()
    await Promise.all([first, second])
    expect(cancelledBeforeReady).toBe(reason)
    expect(connectStdio).toHaveBeenCalledTimes(1)
    expect(callStdioTool).toHaveBeenCalledTimes(1)
    expect(callStdioTool).toHaveBeenCalledWith(expect.anything(), dormant.id, 'lookup', { keep: true })
  })

  it('publishes warm-cache tools found by discovery without spawning the connector', async () => {
    vi.mocked(discoverPluginConfigs).mockResolvedValue([{ ...dormant }])
    const { instance, published } = manager()
    await instance.initAll()
    await vi.advanceTimersByTimeAsync(250)
    expect(connectStdio).not.toHaveBeenCalled()
    expect(published).toHaveBeenCalledOnce()
    expect(lastCatalog(published)).toEqual(['plugin_fixture-plugin_dormant__lookup:cached lookup'])
    expect(instance.getServers()).toMatchObject([{
      status: 'disconnected', onDemand: true, tools: ['lookup'],
      toolInfos: [{ name: 'lookup', description: 'cached lookup' }],
    }])
    const state = instance.servers.get('dormant')!
    for (const status of ['error', 'connecting', 'connected'] as const) {
      state.status = status
      expect(instance.getServers()[0]?.onDemand).toBeUndefined()
    }
    state.status = 'disconnected'
    state.config.enabled = false
    expect(instance.getServers()[0]?.onDemand).toBeUndefined()
  })

  it('routes duplicate names to the right server through a lazy start and rejects stale bare calls', async () => {
    const { instance } = manager()
    const raw = 'create_branch'
    const tool = { ...cachedTool, name: raw }
    const first = { ...dormant, name: 'Design', sourceType: 'user' as const }
    const second = { ...cold, name: 'Git', sourceType: 'user' as const }
    hoisted.cache[fingerprint(dormant)] = [tool]
    hoisted.cache[fingerprint(cold)] = [tool]
    vi.mocked(discoverPluginConfigs).mockResolvedValue([first, second])
    await instance.initAll()
    const activate = (id: string) => {
      const s = instance.servers.get(id)!
      s.tools = [raw]
      s.toolSchemas.set(raw, tool)
      s.status = 'connected'
    }
    activate(first.id)
    const catalog = instance.getExternalToolSchemas()
    expect(catalog).toHaveLength(2)
    const names = catalog.map(s => s.name)
    expect(new Set(names).size).toBe(2)
    expect(instance.externalServerOf(raw)).toBeUndefined()
    vi.mocked(connectStdio).mockImplementationOnce(async (_, id) => activate(id))
    for (const [idx, target] of [first, second].entries()) {
      expect(instance.externalServerOf(names[idx]!)).toBe(target.id)
      await instance.callTool(names[idx]!, {})
      expect(callStdioTool).toHaveBeenLastCalledWith(expect.anything(), target.id, raw, {})
    }
    expect(instance.getExternalToolSchemas().map(s => s.name)).toEqual(names)
    await instance.removeServer(first.id)
    expect(instance.externalServerOf(names[0]!)).toBeUndefined()
    expect(instance.externalServerOf(raw)).toBeUndefined()
    expect(instance.externalServerOf(names[1]!)).toBe(second.id)
  })

  it('publishes an empty catalog when a dormant connector is removed', async () => {
    vi.mocked(discoverPluginConfigs).mockResolvedValue([{ ...dormant }])
    const { instance, published } = manager()
    await instance.initAll()
    await vi.advanceTimersByTimeAsync(250)
    published.mockClear()
    await instance.removeServer('dormant')
    await vi.advanceTimersByTimeAsync(250)
    expect(published).toHaveBeenCalledOnce()
    expect(lastCatalog(published)).toEqual([])
  })

  it('does not republish an unchanged catalog on repeated discovery', async () => {
    vi.mocked(discoverPluginConfigs).mockResolvedValue([{ ...dormant }])
    const { instance, published } = manager()
    await instance.initAll()
    await vi.advanceTimersByTimeAsync(250)
    published.mockClear()
    await instance.initAll()
    await vi.advanceTimersByTimeAsync(250)
    expect(published).not.toHaveBeenCalled()
  })

  it('publishes same-count schema changes and discovery removal', async () => {
    vi.mocked(discoverPluginConfigs).mockResolvedValue([{ ...dormant }])
    const { instance, published } = manager()
    await instance.initAll()
    await vi.advanceTimersByTimeAsync(250)
    published.mockClear()
    const schemas = hoisted.cache[fingerprint(dormant)] as typeof cachedTool[]
    schemas[0] = { ...cachedTool, description: 'updated lookup' }
    await instance.initAll()
    await vi.advanceTimersByTimeAsync(250)
    expect(published).toHaveBeenCalledOnce()
    expect(lastCatalog(published)).toEqual(['plugin_fixture-plugin_dormant__lookup:updated lookup'])
    published.mockClear()
    vi.mocked(discoverPluginConfigs).mockResolvedValue([])
    await instance.initAll()
    await vi.advanceTimersByTimeAsync(250)
    expect(published).toHaveBeenCalledOnce()
    expect(lastCatalog(published)).toEqual([])
  })

  it('does not defer explicit removal behind an unrelated pending connection', async () => {
    vi.mocked(discoverPluginConfigs).mockResolvedValue([{ ...dormant }])
    const { instance, published } = manager()
    await instance.initAll()
    await vi.advanceTimersByTimeAsync(250)
    published.mockClear()
    let finish!: () => void
    vi.mocked(discoverPluginConfigs).mockResolvedValue([{ ...dormant }, { ...cold }])
    vi.mocked(connectStdio).mockImplementationOnce(() => new Promise<void>(done => { finish = done }))
    const pending = instance.initAll()
    await vi.advanceTimersByTimeAsync(250)
    await instance.removeServer('dormant')
    expect(published).toHaveBeenCalledOnce()
    expect(lastCatalog(published)).toEqual([])
    await vi.advanceTimersByTimeAsync(250)
    expect(published).toHaveBeenCalledOnce()
    finish()
    await pending
  })

  it('withholds the intermediate catalog while a connector is connecting', async () => {
    vi.mocked(discoverPluginConfigs).mockResolvedValue([{ ...dormant }, { ...cold }])
    let finish!: () => void
    vi.mocked(connectStdio).mockImplementationOnce(async (context, id) => {
      await new Promise<void>(done => { finish = done })
      const state = context.servers.get(id)!
      state.tools = ['fresh']
      state.toolSchemas = new Map([['fresh', { name: 'fresh', description: 'live fresh', inputSchema: { type: 'object' } }]])
    })
    const { instance, published } = manager()
    const pending = instance.initAll()
    await vi.advanceTimersByTimeAsync(250)
    expect(published).not.toHaveBeenCalled()
    finish()
    await pending
    await vi.advanceTimersByTimeAsync(250)
    expect(published).toHaveBeenCalledOnce()
    expect(lastCatalog(published)).toEqual([
      'plugin_fixture-plugin_cold__fresh:live fresh',
      'plugin_fixture-plugin_dormant__lookup:cached lookup',
    ])
  })
})
