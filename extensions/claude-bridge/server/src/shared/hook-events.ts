import { capabilitiesOf } from './engine-capabilities'
// Event availability only. The server separately checks handler and source policy.
import type { AgentEngineId } from './agent-events'

export const CLI_HOOK_EVENTS = [
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PostToolBatch',
  'Notification',
  'UserPromptSubmit',
  'UserPromptExpansion',
  'SessionStart',
  'SessionEnd',
  'Stop',
  'StopFailure',
  'SubagentStart',
  'SubagentStop',
  'PreCompact',
  'PostCompact',
  'PermissionRequest',
  'PermissionDenied',
  'MessageDisplay',
  'Elicitation',
  'ElicitationResult',
  'TaskCreated',
  'TaskCompleted',
  'TeammateIdle',
  'Setup',
  'DirectoryAdded',
  'InstructionsLoaded',
  'ConfigChange',
  'CwdChanged',
  'FileChanged',
  'WorktreeCreate',
  'WorktreeRemove',
] as const
export type CliHookEvent = (typeof CLI_HOOK_EVENTS)[number]

export const BRIDGE_HOOK_EVENTS = [
  'BridgeReconnect',
  'MicAudioDetected',
  'ConnectorStatusChanged',
  'AutoUpdateAvailable',
  'PluginInstalled',
  'PluginUninstalled',
  'MarketplaceUpdated',
] as const
export type BridgeHookEvent = (typeof BRIDGE_HOOK_EVENTS)[number]
export type HookEvent = CliHookEvent | BridgeHookEvent

export const HOOK_EVENTS = [...CLI_HOOK_EVENTS, ...BRIDGE_HOOK_EVENTS] as const
const known = new Set<string>(HOOK_EVENTS)
export function isHookEvent(name: string): name is HookEvent {
  return known.has(name)
}

export const TOOL_HOOK_EVENTS = ['PreToolUse', 'PostToolUse', 'PostToolUseFailure'] as const
export type HookMode = 'native' | 'bridge' | 'unavailable'

const claudeNative = new Set<HookEvent>(CLI_HOOK_EVENTS)
const agyNative = new Set<HookEvent>(['SessionStart', 'UserPromptSubmit', ...TOOL_HOOK_EVENTS, 'Stop', 'StopFailure'])
// Codex receives the same seven events through Bridge's app-server and MCP adapters.
const relayed = new Set<HookEvent>([
  'PermissionRequest',
  'TaskCreated',
  'TaskCompleted',
  'TeammateIdle',
  'PreCompact',
  'PostCompact',
  'SubagentStart',
  'SubagentStop',
  'Notification',
  'SessionEnd',
])
// Only Bridge events with an actual producer.
const observed = new Set<HookEvent>([
  'BridgeReconnect',
  'ConnectorStatusChanged',
  'PluginInstalled',
  'PluginUninstalled',
  'MarketplaceUpdated',
])

export function hookExecutionMode(engine: AgentEngineId, event: HookEvent): HookMode {
  if (observed.has(event)) return 'bridge'
  if (capabilitiesOf(engine)?.hookMark === null) return claudeNative.has(event) ? 'native' : 'unavailable'
  if (agyNative.has(event)) return capabilitiesOf(engine)?.hookMark === 'antigravityHook' ? 'native' : 'bridge'
  return relayed.has(event) ? 'bridge' : 'unavailable'
}
