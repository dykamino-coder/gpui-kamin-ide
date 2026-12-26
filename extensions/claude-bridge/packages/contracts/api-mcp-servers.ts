import type { ExternalMcpServerConfig, ExternalMcpServerInfo, McpPromptInfo, McpRegistryEntry, McpResourceInfo } from './mcp-types.js'

/** External MCP servers: configuration, tests, OAuth, resources, prompts, registry, elicitations and progress. */
export interface McpServersApi {
  // ─── External MCP Servers ────────────────────────
  getMcpServers(): Promise<ExternalMcpServerInfo[]>
  addMcpServer(config: Omit<ExternalMcpServerConfig, 'id'>): Promise<ExternalMcpServerInfo>
  updateMcpServer(
    id: string,
    config: Partial<Omit<ExternalMcpServerConfig, 'id'>>,
  ): Promise<ExternalMcpServerInfo | null>
  removeMcpServer(id: string): Promise<void>
  toggleMcpServer(id: string, enabled: boolean): Promise<void>
  testMcpServer(id: string): Promise<{ ok: boolean; tools: string[]; error?: string }>
  getMcpTestLog(id: string): Promise<Array<{ ts: number; level: string; msg: string }>>
  clearMcpTestLog(id: string): Promise<void>
  onMcpTestLog(cb: (payload: { id: string; entry: { ts: number; level: string; msg: string } }) => void): () => void
  onMcpTestLogCleared(cb: (payload: { id: string }) => void): () => void
  oauthConnectMcpServer(id: string): Promise<{ ok: boolean; error?: string }>
  oauthDisconnectMcpServer(id: string): Promise<{ ok: boolean }>
  oauthMcpStatus(id: string): Promise<{ connected: boolean }>
  getMcpResources(id: string): Promise<McpResourceInfo[]>
  readMcpResource(id: string, uri: string): Promise<{ ok: boolean; result?: unknown; error?: string }>
  getMcpPrompts(id: string): Promise<McpPromptInfo[]>
  getMcpPrompt(
    id: string,
    name: string,
    args?: Record<string, unknown>,
  ): Promise<{ ok: boolean; result?: unknown; error?: string }>
  listMcpRegistry(): Promise<{ ok: boolean; servers: McpRegistryEntry[]; error?: string }>
  onMcpElicitationResolved(callback: (requestId: string) => void): () => void
  onMcpElicitation(
    callback: (req: {
      requestId: string
      serverId: string
      serverName: string
      message?: string
      requestedSchema?: unknown
      /** The chat whose tool call the connector is answering. */
      tabId?: string
      /** Without `tabId`: the chats that call the connector now; any of them may be the one that asks. */
      calledFrom?: string[]
    }) => void,
  ): () => void
  respondMcpElicitation(requestId: string, payload: unknown): void
  onMcpProgress(
    callback: (p: {
      serverId: string
      serverName: string
      progressToken: unknown
      progress: number
      total?: number
      message?: string
    }) => void,
  ): () => void
  onMcpServersChanged(callback: (servers: ExternalMcpServerInfo[]) => void): () => void
}
