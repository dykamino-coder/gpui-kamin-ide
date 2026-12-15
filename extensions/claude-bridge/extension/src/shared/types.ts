// Public data shared by the IDE, browser workspace and embedding client.
// Only the host's additional launch and persistence fields belong here.
import type * as Shared from '../../../webview/shared/types'

export {
  AGENT_ENGINES,
  KNOWN_ENGINES,
  LEGACY_ENGINE,
  isAgentEngine,
  undescribedEngine,
} from '../../../webview/shared/types'

export type {
  AgentEngine,
  AgentEngineInfo,
  AgentPreferencesPayload,
  CodexAccountInfo,
  CodexModelInfo,
  CodexModelsPayload,
  ConnectionRefusal,
  ConnectionState,
  DescribedEngineInfo,
  ElicitationRequest,
  EngineAuth,
  EngineAuthState,
  EngineModelsPayload,
  KaminBridgeApi,
  KnownAgentEngine,
  MarketplaceInfo,
  MarketplacePlugin,
  McpPromptInfo,
  McpActivity,
  McpRegistryEntry,
  McpResourceInfo,
  McpResourceTemplateInfo,
  McpToolCall,
  McpToolInfo,
  PermissionDecision,
  PermissionRequest,
  PersistedTabState,
  SavedSession,
  SessionUsage,
  SessionUsageWindow,
  TreeNode,
  WorkspacePermissionMode,
} from '../../../webview/shared/types'

export interface ConnectionConfig extends Shared.ConnectionConfig {
  /** Restored per-tab effort, applied before the first model request. */
  effort?: string
}

export interface TabInfo extends Shared.TabInfo {
  /** The host persists the previous mode and reset notice as well. */
  permissionSelection?: import('../../../server/src/shared/permission-policy').PermissionSelection
}

export interface StartState extends Shared.StartState {
  config: ConnectionConfig
  tabs: TabInfo[]
}

export interface ExternalMcpServerConfig extends Shared.ExternalMcpServerConfig {
  /** Default working directory for stdio servers declared by a project's .mcp.json. */
  projectRoot?: string
}

export interface ExternalMcpServerInfo extends Shared.ExternalMcpServerInfo, ExternalMcpServerConfig {}

export type { SubmissionContext, SubmissionUpdate } from '../../../server/packages/submission-contract/index'
