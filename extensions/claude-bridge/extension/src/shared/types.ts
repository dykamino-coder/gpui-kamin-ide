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

/** Sent with a submission: the composer draft that produced it. */
export interface SubmissionContext {
  original?: import('../../../server/src/shared/navigation').NavigationDraft
}
export interface SubmissionUpdate {
  /** A refusal its chat's input could not take back: the host keeps it whole
   *  (claimed through claimRefusalRestores) and views offer it back. */
  kept?: { bytes: number }
  /** Receipts to views carry no text (the sender has it): at most a preview. */
  preview?: string
  /** The preview is the start of a longer text: the host gives the whole by id (submission:draft). */
  truncated?: boolean
  navigation?: import('../../../server/src/shared/navigation').NavigationPanel
  /** Addressed action refusal; never changes the delivery outcome. */
  actionRejected?: boolean
  localResponseTitle?: string
  /** Local CLI output, without a model turn or terminal panel. */
  localResponse?: string
  localResponseKind?: 'session-help'
  localResponseEngine?: string
  /** Dismiss acknowledged that a replacement CLI has no such receipt. */
  receiptMissing?: boolean
  /** Explicit close is valid only for this observed dialog epoch. */
  dialogEpoch?: string
  /** Refused before reaching the engine; its draft goes back to a composer. */
  rejected?: boolean
  /** The refused draft (text and attachments), for whichever view receives it. */
  restore?: import('../../../server/src/shared/navigation').NavigationDraft
  /** Repeated state on attach or duplicate send; never restores a draft. */
  snapshot?: boolean
  committed?: boolean

  id: string
  text?: string
  state?: 'queued' | 'sending' | 'native' | 'read' | 'cancelled' | 'uncertain' | 'fallback'
  uuid?: string
  cancelable?: boolean
  retryable?: boolean
  warning?: string
  capable?: boolean
  /** Server time (ms) the server first accepted this id. */
  createdAt?: number
  /** Reattach snapshot (`id: ''`): ids the server still tracks. */
  known?: string[]
}
