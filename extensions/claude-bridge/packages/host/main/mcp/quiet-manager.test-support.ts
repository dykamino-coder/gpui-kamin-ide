import type { BrowserWindow } from '@kaminide/host-compat'
import { afterEach, vi } from 'vitest'
import type { ExternalMcpServerConfig } from '../../shared/types'

// A connector manager without a disk, without discovery and without processes:
// what there is to connect and what is cached is the test's own.

const saved = vi.hoisted(() => ({ schemas: {} as Record<string, unknown> }))
vi.mock('vscode', () => ({}))
vi.mock('./state-persistence', () => ({
  getMcpStore: () => ({ get: () => [], set: () => {} }),
  loadToolSchemaCache: () => saved.schemas,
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

import { McpServerManager } from './manager'

/** A connector of a plugin, known by its command. */
export const pluginConnector = (name: string, command: string): ExternalMcpServerConfig => ({
  id: name, name, type: 'stdio', command, enabled: true,
  autoDiscovered: true, sourceType: 'plugin', pluginName: 'fixture-plugin',
})

/** The tools of this connector are known from an earlier start. */
export function cacheTools<T extends object>(config: ExternalMcpServerConfig, ...tools: T[]): T[] {
  saved.schemas[JSON.stringify([config.type, config.command ?? null, config.args ?? null, null, null, null, null])] = tools
  return tools
}

const managers: McpServerManager[] = []
export function quietManager(): McpServerManager {
  const manager = new McpServerManager({ isDestroyed: () => false, webContents: { send: vi.fn() } } as unknown as BrowserWindow)
  managers.push(manager)
  return manager
}
afterEach(() => {
  for (const manager of managers.splice(0)) manager.dispose()
  saved.schemas = {}
  vi.clearAllMocks()
})
