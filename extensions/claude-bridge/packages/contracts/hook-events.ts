// Hook event names and the capability table (hook-cells*.ts) that says what
// each engine does with each of them. Event availability only: the server
// separately checks handler and source policy.
import type { AgentEngineId } from './agent-events.js'
import { BRIDGE_EVENT, NO_PRODUCER, unavailable, type HookCell, type HookMode } from './hook-cells.js'
import { CLAUDE_CLI_CELLS } from './hook-cells-claude.js'
import { CODEX_CLI_CELLS } from './hook-cells-codex.js'
import { ANTIGRAVITY_CLI_CELLS } from './hook-cells-antigravity.js'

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
export type { HookCell, HookMode }

/** The events Claude Code runs a `prompt` hook on; it skips one declared elsewhere. */
export const PROMPT_HOOK_EVENTS: ReadonlySet<string> = new Set<CliHookEvent>([
  'PermissionDenied',
  'PermissionRequest',
  'PostToolBatch',
  'PostToolUse',
  'PostToolUseFailure',
  'PreToolUse',
  'Stop',
  'SubagentStop',
  'TaskCompleted',
  'TaskCreated',
  'TeammateIdle',
  'UserPromptExpansion',
  'UserPromptSubmit',
])

// Bridge's own events are the same for every engine's chat: a connected
// producer runs them, and the two without one run nowhere.
const BRIDGE_CELLS: Record<BridgeHookEvent, HookCell> = {
  BridgeReconnect: BRIDGE_EVENT,
  MicAudioDetected: NO_PRODUCER,
  ConnectorStatusChanged: BRIDGE_EVENT,
  AutoUpdateAvailable: NO_PRODUCER,
  PluginInstalled: BRIDGE_EVENT,
  PluginUninstalled: BRIDGE_EVENT,
  MarketplaceUpdated: BRIDGE_EVENT,
}

/** The capability table: one cell per engine and event. A new engine is one
 *  more column, and the compiler reports an engine or an event without a cell. */
export const HOOK_TABLE: Readonly<Record<AgentEngineId, Readonly<Record<HookEvent, HookCell>>>> = {
  claude: { ...CLAUDE_CLI_CELLS, ...BRIDGE_CELLS },
  codex: { ...CODEX_CLI_CELLS, ...BRIDGE_CELLS },
  antigravity: { ...ANTIGRAVITY_CLI_CELLS, ...BRIDGE_CELLS },
}

/** An engine's display name with its cell, for a page that shows support. */
export const HOOK_ENGINE_LABELS: Readonly<Record<AgentEngineId, string>> = {
  claude: 'Claude',
  codex: 'ChatGPT',
  antigravity: 'Antigravity',
}

/** A name outside the table (an engine's own callback, a stored value this
 *  server does not know) runs nowhere: the lookup is total. */
const UNKNOWN = unavailable('not a hook event of this table')

export function hookSupport(engine: AgentEngineId, event: HookEvent): HookCell {
  return HOOK_TABLE[engine]?.[event] ?? UNKNOWN
}

/** Every engine's cell for one event, under the engine's display name. */
export function hookSupportRow(event: HookEvent): Array<HookCell & { engine: string }> {
  return (Object.keys(HOOK_TABLE) as AgentEngineId[]).map((engine) => ({
    engine: HOOK_ENGINE_LABELS[engine],
    ...hookSupport(engine, event),
  }))
}

export function hookExecutionMode(engine: AgentEngineId, event: HookEvent): HookMode {
  return hookSupport(engine, event).mode
}
