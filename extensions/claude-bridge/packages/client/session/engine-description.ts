/** Engine ids are short lowercase tokens (the server registry's keys). */
const ENGINE_ID = /^[a-z][a-z0-9_-]{0,63}$/
export function isAgentEngine(value: unknown): value is string {
  return typeof value === 'string' && ENGINE_ID.test(value)
}

export const AGENT_ENGINES = ['claude', 'codex', 'antigravity'] as const
/** Причина отказа запуска движка, независимая от текста сервера. */
export type EngineRefusalKind = 'sign-in' | 'disabled' | 'limit' | 'unavailable'
export type KnownAgentEngine = (typeof AGENT_ENGINES)[number]
/** An engine id as the server's registry names it. Opaque to the client: an
 *  engine the server describes is a full engine here without a client release;
 *  what it can do comes from its description, never from its name. */
export type AgentEngine = KnownAgentEngine | (string & {})
/** The engine of data that names none (servers that do not tag it run it). */
export const LEGACY_ENGINE: AgentEngine = 'claude'

/** An engine as the server's registry describes it to the chat (agent:preferences
 *  `engines`, server session-ws-agent.ts agentEngineInfos): the chat builds its
 *  menus from these instead of naming engines. */
export interface AgentEngineInfo {
  /** Dashboard product mark; missing on older servers. */
  brandIcon?: import('./engine-icons.js').EngineBrandIcon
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
  consoleLogOnly?: boolean
  supportsUserCommands?: boolean
  consoleModeHint: string | null
  consoleWaitsForOutput: boolean
  saysNoPlanLimits: boolean
  /** The native CLI delegates permission enforcement to the client gateway. */
  workspacePermissionsFollowMode?: boolean
  immediateClarification?: boolean
  /** Native interactive commands; absent on legacy servers. */
  slashCommands?: readonly { name: string; description: string }[]
  /** Price table of the engine's usage lines (@kamin/bridge-contracts/engine-pricing); absent from older servers. */
  pricing?: 'anthropic' | 'openai' | 'google' | 'unpriced'
}
export type DashboardEngineId = KnownAgentEngine

/** A model an engine offers, as the server lists it (`engine:models`). */
export interface EngineModelInfo {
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
