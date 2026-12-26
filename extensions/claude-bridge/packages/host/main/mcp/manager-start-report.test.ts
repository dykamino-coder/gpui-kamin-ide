import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrowserWindow } from '@kaminide/host-compat'
import type { ExternalMcpServerConfig } from '../../shared/types'
import { McpServerManager } from './manager'

// 1.0.188 live round, #1919 (2a): a working plugin server with cached tools is
// started at its first call, not at startup. Its start report must not say it
// failed: the model was told "could not start its process: not started" and
// did not look for its tools.
const lazy: ExternalMcpServerConfig = {
  id: 'lazy', name: 'lazy', type: 'stdio', command: 'never-spawn', enabled: true,
  autoDiscovered: true, sourceType: 'plugin', pluginName: 'fixture-plugin',
}
const fingerprint = (c: ExternalMcpServerConfig) =>
  JSON.stringify([c.type, c.command ?? null, c.args ?? null, null, null, null, null])
const cachedTool = { name: 'echo', description: 'cached echo', inputSchema: { type: 'object', properties: {} } }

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
vi.mock('./transports/stdio', () => ({ connectStdio: vi.fn(), stdioWorkingDirectory: () => '/fixture' }))

import { discoverPluginConfigs } from './discovery'
import { connectStdio } from './transports/stdio'

const managers: McpServerManager[] = []
beforeEach(() => {
  hoisted.cache = { [fingerprint(lazy)]: [{ ...cachedTool }] }
})
afterEach(() => {
  for (const instance of managers.splice(0)) instance.dispose()
  vi.clearAllMocks()
})

function manager(): McpServerManager {
  const instance = new McpServerManager({ isDestroyed: () => false, webContents: { send: vi.fn() } } as unknown as BrowserWindow)
  managers.push(instance)
  return instance
}

it('reports a server held for its first call as not failed, with its cached tools', async () => {
  vi.mocked(discoverPluginConfigs).mockResolvedValue([{ ...lazy }])
  const instance = manager()
  await instance.initAll()
  expect(connectStdio).not.toHaveBeenCalled()
  const [server] = instance.getServers()
  expect(server!.start).toEqual({ id: 'lazy', name: 'lazy', stage: 'spawn', ok: true, tools: 1 })
  expect(server!.start).not.toHaveProperty('reason')
})

it('does not report a cold server as failed before its connect has begun', async () => {
  const cold = { ...lazy, id: 'cold', name: 'cold', command: 'cold-spawn' }
  let release: () => void = () => {}
  vi.mocked(connectStdio).mockImplementation(() => new Promise<void>((resolve) => (release = resolve)))
  vi.mocked(discoverPluginConfigs).mockResolvedValue([cold])
  const instance = manager()
  // Before initAll reaches it the server is known and not started yet.
  const starting = instance.initAll()
  for (const server of instance.getServers()) expect(server.start?.ok).toBe(true)
  await vi.waitFor(() => expect(connectStdio).toHaveBeenCalled())
  release()
  await starting
})
