// Public data shared by the IDE, browser workspace and embedding client.
// Only the host's additional launch and persistence fields belong here.
import type * as Shared from '@kamin/bridge-contracts/types'

export {
  AGENT_ENGINES,
  KNOWN_ENGINES,
  LEGACY_ENGINE,
  isAgentEngine,
  undescribedEngine,
} from '@kamin/bridge-contracts/types'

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
  ExternalMcpServerConfig,
  ExternalMcpServerInfo,
  KaminBridgeApi,
  KnownAgentEngine,
  MarketplaceInfo,
  MarketplacePlugin,
  McpPromptInfo,
  McpActivity,
  McpRegistryEntry,
  McpResourceInfo,
  McpResourceTemplateInfo,
  McpServerStart,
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
} from '@kamin/bridge-contracts/types'

export interface ConnectionConfig extends Shared.ConnectionConfig {
  /** Restored per-tab effort, applied before the first model request. */
  effort?: string
}

export interface TabInfo extends Shared.TabInfo {
  /** The host persists the previous mode and reset notice as well. */
  permissionSelection?: import('@kamin/bridge-contracts/permission-policy').PermissionSelection
}

export interface StartState extends Shared.StartState {
  config: ConnectionConfig
  tabs: TabInfo[]
}

export type { SubmissionContext, SubmissionUpdate } from '@kamin/bridge-submissions'
