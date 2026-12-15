import { ENGINE_ICONS } from '@kamin/bridge-contracts/engine-icons'
import { SLASH_COMMANDS } from '@kamin/bridge-contracts/claude-chat-commands'
import { CODEX_CHAT_COMMANDS } from '@kamin/bridge-contracts/codex-chat-commands'
import { ANTIGRAVITY_CHAT_COMMANDS } from '@kamin/bridge-contracts/antigravity-chat-commands'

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
/** The engines this client knew before servers described them (KNOWN_ENGINES,
 *  the stand-in registry for an older server). */
export const AGENT_ENGINES = ['claude', 'codex', 'antigravity'] as const

export type KnownAgentEngine = (typeof AGENT_ENGINES)[number]

/** An engine id as the server's registry names it. Opaque to the client: an
 *  engine the server describes is a full engine here without a client release;
 *  what it can do comes from its description, never from its name. */
export type AgentEngine = KnownAgentEngine | (string & {})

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

/** An engine as the server's registry describes it to the chat (agent:preferences
 *  `engines`, server session-ws-agent.ts agentEngineInfos): the chat builds its
 *  menus from these instead of naming engines. */
export interface AgentEngineInfo {
  /** Dashboard product mark; missing on older servers. */
  brandIcon?: import('@kamin/bridge-contracts/engine-icons').EngineBrandIcon
  id: AgentEngine
  name: string
  /** Font Awesome icon (`fa-…`). */
  icon: string
  /** The main-agent menu's line. */
  newChats: string
  /** The CLI's own name, heading its permission modes. */
  cliName: string
  /** Session permission modes (session:claude-permissions) or the engine's collaboration modes. */
  modes: 'session' | 'collaboration'
  /** The chat shows the level the engine reports, not the user's last pick. */
  reportsEffort: boolean
  /** Whether a conversation exposes a terminal console. */
  hasConsole?: boolean
  supportsUserCommands?: boolean
  consoleModeHint: string | null
  consoleWaitsForOutput: boolean
  saysNoPlanLimits: boolean
  /** The native CLI delegates permission enforcement to the client gateway. */
  workspacePermissionsFollowMode?: boolean
  immediateClarification?: boolean
  /** Native interactive commands; absent on legacy servers. */
  slashCommands?: readonly { name: string; description: string }[]
  /** Price table of the engine's usage lines (server shared/engine-pricing.ts); absent from older servers. */
  pricing?: 'anthropic' | 'openai' | 'google' | 'unpriced'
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
