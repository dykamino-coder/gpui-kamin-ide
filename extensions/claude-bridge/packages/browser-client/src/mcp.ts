// The MCP servers the workspace host connects for its sessions.
import type { ChannelPort } from './connection'
import type { Dispose } from './transport'
import type { McpActivity, McpCallResult, McpPromptInfo, McpRegistryResult, McpResourceInfo, McpServer, McpServerInput, McpTestResult, TabId } from './types'

export interface McpApi {
  servers(): Promise<McpServer[]>
  /** False until the host has finished connecting the configured servers. */
  ready(): Promise<boolean>
  addServer(config: McpServerInput): Promise<McpServer | null>
  /** Null when the server is unknown, comes from a plugin or project file, or the new name is taken. */
  updateServer(id: string, patch: Partial<McpServerInput>): Promise<McpServer | null>
  removeServer(id: string): Promise<void>
  setServerEnabled(id: string, enabled: boolean): Promise<void>
  testServer(id: string): Promise<McpTestResult>
  oauthStatus(id: string): Promise<{ connected: boolean }>
  oauthDisconnect(id: string): Promise<{ ok: boolean }>
  resources(id: string): Promise<McpResourceInfo[]>
  readResource(id: string, uri: string): Promise<McpCallResult>
  prompts(id: string): Promise<McpPromptInfo[]>
  getPrompt(id: string, name: string, args?: Record<string, string>): Promise<McpCallResult>
  registry(): Promise<McpRegistryResult>
  onServersChanged(listener: (servers: McpServer[]) => void): Dispose
  /** Tool calls the host executes for a session, as they start and finish. */
  onActivity(listener: (tab: TabId, activity: McpActivity) => void): Dispose
}

export const mcpApi = (host: ChannelPort): McpApi => ({
  servers: () => host.invoke<McpServer[]>('mcp:get-servers'),
  ready: () => host.invoke<boolean>('mcp:status'),
  addServer: (config) => host.invoke<McpServer | null>('mcp:add-server', config),
  updateServer: (id, patch) => host.invoke<McpServer | null>('mcp:update-server', id, patch),
  removeServer: (id) => host.invoke<void>('mcp:remove-server', id),
  setServerEnabled: (id, enabled) => host.invoke<void>('mcp:toggle-server', id, enabled),
  testServer: (id) => host.invoke<McpTestResult>('mcp:test-server', id),
  oauthStatus: (id) => host.invoke<{ connected: boolean }>('mcp:oauth-status', id),
  oauthDisconnect: (id) => host.invoke<{ ok: boolean }>('mcp:oauth-disconnect', id),
  resources: (id) => host.invoke<McpResourceInfo[]>('mcp:get-resources', id),
  readResource: (id, uri) => host.invoke<McpCallResult>('mcp:read-resource', id, uri),
  prompts: (id) => host.invoke<McpPromptInfo[]>('mcp:get-prompts', id),
  getPrompt: (id, name, args) => host.invoke<McpCallResult>('mcp:get-prompt', id, name, ...(args ? [args] : [])),
  registry: () => host.invoke<McpRegistryResult>('mcp:registry-list'),
  onServersChanged: (listener) =>
    host.on('mcp-servers-changed', (servers) => listener(Array.isArray(servers) ? (servers as McpServer[]) : [])),
  onActivity: (listener) => host.on('mcp-activity', (tab, activity) => listener(tab as TabId, activity as McpActivity)),
})
