import type { SessionUsage } from './engine-types.js'
import type { TreeNode } from './mcp-types.js'
import type { ConnectionConfig } from './connection-types.js'
import type { SavedSession } from './mcp-types.js'
import type { AgentEngine } from './engine-types.js'
import type { EngineModelsPayload } from './connection-types.js'
import type { AgentPreferencesPayload } from './connection-types.js'
import type { CodexModelsPayload } from './connection-types.js'
import type { CodexAccountInfo } from './connection-types.js'
import type { ExternalMcpServerInfo } from './mcp-types.js'
import type { ExternalMcpServerConfig } from './mcp-types.js'
import type { McpResourceInfo } from './mcp-types.js'
import type { McpPromptInfo } from './mcp-types.js'
import type { McpRegistryEntry } from './mcp-types.js'
import type { PluginContents } from '@kamin/bridge-contracts/plugin-contents'
import type { MarketplaceInfo } from './mcp-types.js'
import type { MarketplacePlugin } from './mcp-types.js'

export interface BridgeApi3 {
  /** The answer did not reach the tab's chat: the question is open again. */
  onQuestionUndelivered(
    callback: (tabId: string, data: { requestId: string; kind: 'askUser' | 'elicitation'; reason: string }) => void,
  ): () => void
  /** The open folder changed while this page was kept: re-read what came from it. */
  onWorkspaceFolderChanged?(callback: (epoch: number) => void): () => void
  // ─── Session Title ─────────────────────────────────
  onSessionTitle(callback: (tabId: string, title: string) => void): () => void
  // ─── Session usage (limits / context) ─────────────
  onSessionUsage(callback: (tabId: string, usage: SessionUsage) => void): () => void
  // ─── Session Tree ──────────────────────────────────
  onTreeUpdate(callback: (tree: TreeNode[]) => void): () => void
  onAgentSpawned(
    callback: (
      tabId: string,
      data: {
        parentSessionId: string
        childSessionId: string
        agentName: string
        description: string
      },
    ) => void,
  ): () => void
  requestTreeUpdate(): void
  onMcpLoading(callback: () => void): () => void
  onMcpReady(callback: () => void): () => void
  getMcpStatus(): Promise<boolean>
  // ─── Resume ────────────────────────────────────────
  resumeSession(config: ConnectionConfig & { conversationId: string }): Promise<string>
  getSavedSessions(): Promise<SavedSession[]>
  removeSavedSession(conversationId: string): Promise<void>
  /** The server's outcome: ok false keeps the conversation (its data was not deleted). */
  deleteSessionData(conversationId: string): Promise<{ ok: boolean; error?: string }>
  // ─── Permissions ────────────────────────────────────
  openPermissionConsole(tabId: string): void
  changeClaudePermissionMode(tabId: string, sessionId: string, mode: string): void
  changeCodexCollaboration(tabId: string, sessionId: string, mode: 'default' | 'plan'): void
  changePermissionMode(tabId: string, mode: string, sessionId?: string, workspaceOnly?: boolean): void
  // ─── Effort ────────────────────────────────────────
  changeEffort(tabId: string, effort: string): void
  /** `inPlace` — горячая смена модели: PTY не перезапускался, консоль
   *  чистить нечего. Отсутствие признака означает настоящий перезапуск. */
  onSessionRestarted(
    callback: (
      tabId: string,
      data: {
        /** Absent when nothing restarted (a refused engine switch). */
        sessionId?: string
        effort?: string
        model?: string
        inPlace?: boolean
        engine?: AgentEngine
        engineSwitch?: import('@kamin/bridge-contracts/engine-switch-timing').EngineSwitchTiming
        engineNotice?: string
      },
    ) => void,
  ): () => void
  // Fired when the user manually Reconnects a tab: the server ended the old
  // session and `--resume`s a BRAND-NEW PTY, so the console must wipe the dead
  // session's screen (broadcast → every iframe clears its own terminal).
  onConsoleReset(callback: (tabId: string) => void): () => void
  // ─── Model ────────────────────────────────────────
  changeModel(tabId: string, model: string, engine?: AgentEngine, shownTurn?: unknown): void
  // ─── Agent engine (Claude / ChatGPT via codex) ─────
  requestCodexModels(tabId: string): void
  /** `preferences`: also answer with one fresh agent:preferences. */
  requestEngineModels(tabId: string, engine: AgentEngine, preferences?: boolean): void
  onEngineModels(callback: (tabId: string, data: EngineModelsPayload) => void): () => void
  setDefaultEngine(tabId: string, engine: AgentEngine): void
  newAgentSession(engine: AgentEngine, model?: string): void
  onAgentPreferences(callback: (tabId: string, data: AgentPreferencesPayload) => void): () => void
  onCodexModels(callback: (tabId: string, data: CodexModelsPayload) => void): () => void
  onCodexAuth(callback: (tabId: string, data: CodexAccountInfo) => void): () => void
  // ─── Model ────────────────────────────────────────
  getTabModel(tabId: string): Promise<string | null>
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
  // ─── Skills ─────────────────────────────────────────
  listSkills(tabId?: string): Promise<import('@kamin/bridge-contracts/skill-item').SkillItem[]>
  listAgents(): Promise<
    Array<{
      name: string
      fileName: string
      description: string
      model: string | null
      tools: string[]
      path: string
      source: string
      color?: string
      effort?: string | number
      maxTurns?: number
      disallowedTools?: string[]
      memory?: string
      isolation?: string
      background?: boolean
    }>
  >
  listOutputStyles(): Promise<Array<{ name: string; description: string; path: string; source: string }>>
  createSkill(name: string, content: string): Promise<{ name: string; fileName: string; path: string }>
  deleteSkill(skillPath: string): Promise<void>
  openSkill(filePath: string): Promise<void>
  readSkill(filePath: string): Promise<string | null>
  showSkillInFolder(filePath: string): Promise<void>
  // ─── Team messaging ──────────────────────────────────
  sendTeamMessage(teamName: string, agentName: string, message: string): Promise<void>
  // ─── Plugins ──────────────────────────────────────────
  listInstalledPlugins(): Promise<
    {
      name: string
      marketplace: string
      version: string
      scope: string
      installPath: string
      isCached: boolean
    }[]
  >
  getPluginContents(pluginDir: string): Promise<PluginContents | null>
  syncPluginCache(pluginName: string, marketplace: string): Promise<{ version: string; cacheDir: string }>
  getPluginSourcePath(pluginName: string, marketplace: string): Promise<string | null>
  openFolder(folderPath: string): void
  revealInExplorer(filePath: string): void
  // ─── Marketplace / Plugin Browser ────────────────────
  listMarketplaces(): Promise<MarketplaceInfo[]>
  browseMarketplace(marketplaceName: string): Promise<MarketplacePlugin[]>
  onPluginsBrowseProgress(
    cb: (p: { marketplace: string; done: number; total: number; current: string | null }) => void,
  ): () => void
  browseNestedMarketplace(pluginPath: string): Promise<MarketplacePlugin[]>
  installPlugin(pluginName: string, marketplace: string, pluginPath: string): Promise<void>
}
