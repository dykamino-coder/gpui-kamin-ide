import { ENGINE_ICONS } from './engine-icons.js'
import { SLASH_COMMANDS } from './claude-chat-commands.js'
import { CODEX_CHAT_COMMANDS } from './codex-chat-commands.js'
import { ANTIGRAVITY_CHAT_COMMANDS } from './antigravity-chat-commands.js'

// Server URL and connection state
export interface SessionUsageWindow {
  scope?: string
  /** `five_hour` | `seven_day` (status-line `rate_limits.*`) */
  id: string
  label: string
  percent: number
  /** ISO reset time */
  resetsAt: string | null
}

/** Live subscription limits + context fill from the CLI status line. */
export interface SessionUsage {
  windows: SessionUsageWindow[]
  contextPercent: number | null
  /** Full-window count; null means unavailable, absence means an older snapshot. */
  contextTokens?: number | null
  contextWindowSize: number | null
  /** Tokens at which the CLI auto-compacts, separate from the CTX denominator. */
  autoCompactAt?: number | null
  model: string | null
  effort: string | null
  observedAt: string
  /** When a CLI reported the shown 5h/7d windows (may predate this
   *  session's CLI, which has none before its first model response). */
  limitsObservedAt?: string | null
  /** The account plan the windows belong to, as the engine reports it
   *  (the dashboard card shows the same value); absent when unknown. */
  plan?: string | null
  /** The agent this snapshot describes; servers that omit it only report
   *  the Claude CLI status line. */
  engine?: AgentEngine
}

/** The agent behind a chat: Claude Code, ChatGPT through Codex CLI, or
 *  Antigravity CLI — the server's registered engines (engine/engines.ts). */
import type { AgentEngine, AgentEngineInfo } from '@kamin/bridge-client/session/engine-description'
export { AGENT_ENGINES } from '@kamin/bridge-client/session/engine-description'
export type { AgentEngine, AgentEngineInfo, KnownAgentEngine } from '@kamin/bridge-client/session/engine-description'

/** A GPT model from the server's codex `model/list`. */
export interface CodexModelInfo {
  id: string
  model: string
  displayName: string
  description: string
  isDefault: boolean
  defaultReasoningEffort: string | null
  reasoningEfforts: string[]
  /** Font Awesome icon of the entry; absent: the engine's. */
  icon?: string
  /** The model id of each level, for an entry whose levels are variants of its id. */
  efforts?: Record<string, string>
}

/** What the client says of an engine it has no description of (the registry
 *  has not arrived, or the engine is newer than this build): its id and no
 *  special traits — never another engine's. */
export function undescribedEngine(id: AgentEngine): DescribedEngineInfo {
  return {
    id,
    name: id,
    icon: 'fa-robot',
    newChats: `New chats run ${id}`,
    cliName: id,
    modes: 'session',
    reportsEffort: false,
    hasConsole: false,
    supportsUserCommands: false,
    consoleModeHint: null,
    consoleWaitsForOutput: false,
    saysNoPlanLimits: false,
    pricing: 'unpriced',
    slashCommands: [],
  }
}

/** The engine of data that names none (servers that do not tag it run it). */
export const LEGACY_ENGINE: AgentEngine = 'claude'

/** The registry as it was before servers sent it (agent:preferences without
 *  `engines`); a newer server's list replaces it. */
export type DescribedEngineInfo = AgentEngineInfo & {
  slashCommands: NonNullable<AgentEngineInfo['slashCommands']>
}

export const KNOWN_ENGINES: readonly DescribedEngineInfo[] = [
  {
    hasConsole: true,
    supportsUserCommands: true,
    brandIcon: ENGINE_ICONS.claude,
    id: 'claude',
    name: 'Claude',
    icon: 'fa-gem',
    newChats: 'New chats run Claude Code',
    cliName: 'Claude Code',
    modes: 'session',
    reportsEffort: false,
    consoleWaitsForOutput: false,
    saysNoPlanLimits: false,
    pricing: 'anthropic',
    slashCommands: SLASH_COMMANDS,
    consoleModeHint:
      'At the idle prompt, use Shift+Tab for Manual, Accept edits, Plan and any extra modes enabled by Claude Code.',
  },
  {
    hasConsole: true,
    supportsUserCommands: true,
    brandIcon: ENGINE_ICONS.codex,
    id: 'codex',
    name: 'ChatGPT',
    icon: 'fa-robot',
    newChats: 'New chats run ChatGPT through Codex',
    cliName: 'Codex',
    slashCommands: CODEX_CHAT_COMMANDS,
    modes: 'collaboration',
    immediateClarification: true,
    reportsEffort: true,
    consoleModeHint: null,
    consoleWaitsForOutput: true,
    saysNoPlanLimits: true,
    pricing: 'openai',
  },
  {
    hasConsole: true,
    supportsUserCommands: true,
    brandIcon: ENGINE_ICONS.antigravity,
    id: 'antigravity',
    name: 'Antigravity',
    icon: 'fa-rocket',
    newChats: 'New chats run the Antigravity CLI',
    cliName: 'Antigravity CLI',
    modes: 'session',
    reportsEffort: true,
    consoleModeHint: null,
    consoleWaitsForOutput: false,
    saysNoPlanLimits: false,
    pricing: 'google',
    workspacePermissionsFollowMode: true,
    immediateClarification: true,
    slashCommands: ANTIGRAVITY_CHAT_COMMANDS,
  },
]

/** How a server that sends no registry (agent:preferences without `engines`)
 *  lists an engine's models: such servers predate engine:models and answer
 *  only the one list request they had. A frozen table of the old protocol,
 *  like KNOWN_ENGINES; an engine without an entry has no list there. */
export const LEGACY_MODEL_REQUESTS: Readonly<Partial<Record<AgentEngine, 'codex:models'>>> = { codex: 'codex:models' }
