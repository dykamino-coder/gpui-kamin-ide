// The renderer API of the Bridge host (`window.kaminBridge`) and the types it
// carries. Each part of the API is one domain file (api-<domain>.ts); every
// name is listed here so the entry exports exactly what it names.
import type { AppApi } from './api-app.js'
import type { ChatApi } from './api-chat.js'
export type { SubmissionApi } from './api-chat.js'
import type { ExtensionsApi } from './api-extensions.js'
import type { FilePanelApi } from './api-file-panel.js'
import type { HistoryApi } from './api-history.js'
import type { HooksApi } from './api-hooks.js'
import type { McpServersApi } from './api-mcp-servers.js'
import type { PluginsApi } from './api-plugins.js'
import type { PromptsApi } from './api-prompts.js'
import type { SessionApi } from './api-session.js'
import type { SourcesApi } from './api-sources.js'
export type { EngineSwitchProgress, SessionRestarted } from './api-session.js'
import type { TabsApi } from './api-tabs.js'

export type { AppApi, ChatApi, FilePanelApi, HistoryApi, HooksApi, McpServersApi, PluginsApi, PromptsApi, SessionApi, SourcesApi, TabsApi }
export { AGENT_ENGINES, KNOWN_ENGINES, LEGACY_ENGINE, LEGACY_MODEL_REQUESTS, undescribedEngine } from './engine-types.js'
export type {
  AgentEngine,
  AgentEngineInfo,
  CodexModelInfo,
  DescribedEngineInfo,
  KnownAgentEngine,
  EngineRefusalKind,
  SessionUsage,
  SessionUsageWindow,
} from './engine-types.js'
export type {
  AgentPreferencesPayload,
  CodexAccountInfo,
  CodexModelsPayload,
  ConnectionConfig,
  ConnectionRefusal,
  ConnectionState,
  EngineAuth,
  EngineAuthState,
  EngineModelsPayload,
} from './connection-types.js'
export type { LayoutState, PersistedTabState, StartState, TabInfo, WorkspacePermissionMode } from './tab-types.js'
export type {
  ElicitationRequest,
  ElicitationResponse,
  ExternalMcpServerConfig,
  ExternalMcpServerInfo,
  McpServerStart,
  MarketplaceInfo,
  MarketplacePlugin,
  McpActivity,
  McpPromptInfo,
  McpRegistryEntry,
  McpResourceInfo,
  McpResourceTemplateInfo,
  McpToolCall,
  McpToolInfo,
  McpToolResult,
  PermissionRequest,
  SavedSession,
} from './mcp-types.js'
export type { PluginContentCounts, PluginContents } from './plugin-contents.js'
export type { SubmissionUpdate } from '@kamin/bridge-submissions'
export { isAgentEngine } from './agent-preferences.js'
export type { PermissionDecision } from './permission-policy.js'

/** The whole renderer API: the union of its domains. */
export interface KaminBridgeApi
  extends TabsApi,
    AppApi,
    ChatApi,
    PromptsApi,
    HistoryApi,
    SessionApi,
    HooksApi,
    McpServersApi,
    PluginsApi,
    SourcesApi,
    ExtensionsApi,
    FilePanelApi {}
