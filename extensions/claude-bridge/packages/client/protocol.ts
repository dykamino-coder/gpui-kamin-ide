// Wire contracts for applications that implement a Bridge transport or an engine adapter.
// Use BridgeSession from the root entry to let the client own the connection.
export {
  AGENT_ENGINES,
  isAgentEngine,
  LEGACY_ENGINE,
  type KnownAgentEngine,
  type AgentEngine,
  type AgentEngineInfo,
  type DashboardEngineId,
  type EngineModelInfo,
  type EngineRefusalKind,
} from './session/engine-description.js'
export { ENGINE_ICONS, type EngineBrandIcon } from './session/engine-icons.js'
export { type ConnectionConfig, type PermissionState } from './session/tab-types.js'
export {
  isCollaborationMode,
  isCollaborationState,
  canChooseCollaboration,
  type CollaborationMode,
  type CollaborationState,
} from './session/collaboration.js'
export {
  DEFAULT_WORKSPACE_PERMISSION,
  PERMISSION_OPTIONS,
  PERMISSION_RESET_NOTICE,
  permissionSelection,
  workspacePermission,
  nativePermission,
  effectivePermission,
  type PermissionDecision,
  type ChatPermissionPolicy,
  type PermissionSelection,
} from './session/permission-policy.js'
export {
  type CommandReport,
  type CommandSnapshot,
  type RunningCommand,
  type ShellSnapshot,
} from './session/command-report.js'
export { type SessionActivityUpdate, type TurnStopState } from './session/session-activity.js'
export { type SessionActivityFrame } from './session/session-activity-frame.js'
export { matchesRange, type HistoryRange } from './session/history-range.js'
export { shortFailureLabel, knownFailure, failureLabel, type TransportFailure } from './session/transport-failure.js'
export type * from './session/client-frames.js'
export type * from './session/client-frames-transfer.js'
export type * from './session/session-create-message.js'
export type * from './session/mcp-timing.js'
export * from './transport/wire-versions.js'
export { ReconnectSchedule } from './transport/schedule.js'
export { Liveness, type LinkLiveness, type LivenessWatch } from './transport/liveness.js'
export { RECONNECT_BASE_MS, SOCKET_OPEN_TIMEOUT_MS, UPDATE_CLOSE_CODE } from './transport/policy.js'
