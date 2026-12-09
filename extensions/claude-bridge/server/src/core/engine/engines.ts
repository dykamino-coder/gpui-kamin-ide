// ============================================================================
// Registry of runnable and staged engines administered by this Bridge server.
//
// Engine tables built here (names, capabilities, tool prefixes) are keyed by DashboardEngineId,
// so the compiler reports a registered engine missing from them. That holds
// only for such tables: a branch like `engine === 'codex' ? … : …` elsewhere
// still sends a newly registered engine down the other branch unnoticed, so
// code outside a driver asks the engine's capabilities instead
// (shared/engine-capabilities.ts, guarded by engine-name-branches.test.ts).
// Engine ids are read where data comes in (conversation manifest, transcript
// line, client message), so code past that point holds a registered engine.
//
// Reading a stored or received engine id has three outcomes, kept apart:
//   - absent: data written before engines were recorded (old Claude chats and
//     clients): it is Claude, as it always was;
//   - known: a registered engine;
//   - unknown: a value this server does not run (a newer server's chat, a typo,
//     a hostile client). It is refused, never run as Claude.
// ============================================================================

import type { AgentEngineId } from '../../shared/agent-events'
import { shellCommand, type EngineAccountDriver, type EngineTerminalLaunch } from './admin-driver'
import type { EngineAdminDriver } from './admin-driver'
import { claudeCardDriver, codexCardDriver, antigravityCardDriver } from './card-drivers'
import { ENGINE_ICONS } from '../../shared/engine-icons'
import { ANTIGRAVITY_CHAT_COMMANDS } from '../../shared/antigravity-chat-commands'
import { SLASH_COMMANDS } from '../../shared/claude-chat-commands'
import { CODEX_CHAT_COMMANDS } from '../../shared/codex-chat-commands'
import { claudeNetwork, codexNetwork, antigravityNetwork, type EngineNetworkDriver } from './network-endpoints'
import type { PricingTable } from '../../shared/engine-pricing'
import { ENGINE_CAPABILITIES, type EngineCapabilities } from '../../shared/engine-capabilities'
import { CLAUDE_RUNTIME_TEXT, type EngineRuntimeText } from '../pty/runtime-settings-context'
import type {
  DashboardEngine,
  DashboardEngineId,
  EngineAdminCapabilities,
  EngineCliStatus,
} from '../../shared/dashboard-engines'

export interface EngineDescriptor {
  readonly id: DashboardEngineId
  readonly runnable: boolean
  /** What the engine can do, asked by code outside its driver instead of its
   *  name (shared/engine-capabilities.ts). */
  readonly capabilities: EngineCapabilities
  readonly admin: EngineAdminCapabilities
  /** The product name users know the engine by. */
  readonly displayName: string
  readonly color: string
  readonly icon: DashboardEngine['icon']
  readonly console: DashboardEngine['console']
  readonly terminal: Readonly<Record<string, () => Promise<EngineTerminalLaunch>>>
  readonly accountDriver?: EngineAccountDriver
  readonly loginCommand: string | null
  readonly accountSource: DashboardEngine['accountSource']
  /** Price table of the engine's usage (shared/engine-pricing.ts). */
  readonly pricing: PricingTable
  readonly cli: {
    readonly command: string
    readonly args: readonly string[]
    readonly invocation?: () => Promise<{ command: string; args: string[]; shell?: boolean }>
    readonly status?: (fresh: boolean) => Promise<EngineCliStatus>
    /** Launch settings of every process of this CLI (version probe and sessions). */
    readonly env?: Readonly<Record<string, string>>
  }
  readonly driver: EngineAdminDriver
  readonly network: EngineNetworkDriver
  /** How the engine's model calls Bridge's MCP tools: `<prefix><tool>`. Claude
   *  reads the `user-tools` server of its .mcp.json (pty/session-settings.ts),
   *  codex the `bridge` server of its thread config (codex/config-toml.ts). */
  readonly mcpToolPrefix: string
  /** How Bridge's standing session rules name this engine's CLI and its
   *  server-side settings directory (pty/session-instructions.ts). */
  readonly runtimeText: EngineRuntimeText
  readonly userComponents: 'native' | 'bridge-text'
  /** Whether a runnable engine starts enabled before an administrator chooses
   *  (engine-enablement.ts). Default true; a runnable engine still awaiting
   *  live verification starts disabled. */
  readonly defaultEnabled?: boolean
  /** How the chat client presents and drives this engine (agent:preferences). */
  readonly chat: EngineChatTraits
}

/** What the chat client needs to know about an engine, so it builds its menus
 *  from this registry instead of naming engines (session-ws-agent.ts). */
export interface EngineChatTraits {
  readonly hasConsole: boolean
  readonly supportsUserCommands?: boolean
  /** Font Awesome icon of the engine in the chat (`fa-…`). */
  readonly icon: string
  /** The main-agent menu's line for this engine. */
  readonly newChats: string
  /** The CLI's own name, as the permission menu heads its modes. */
  readonly cliName: string
  /** Where the chat's modes come from: the session's permission modes
   *  (session:claude-permissions) or the engine's collaboration modes. */
  readonly modes: 'session' | 'collaboration'
  /** The chat shows the effort level the engine reports, not the user's last pick. */
  readonly reportsEffort: boolean
  /** How to change the mode in the engine's own console, when it has a way. */
  readonly consoleModeHint: string | null
  /** The chat console shows no CLI output until the engine writes some. */
  readonly consoleWaitsForOutput: boolean
  /** The limits row says when the server has no plan windows for a chat. */
  readonly saysNoPlanLimits: boolean
  /** Commands supported by this driver. Every descriptor supplies its catalog;
   * an empty list deliberately offers no built-ins. */
  readonly slashCommands: readonly { name: string; description: string }[]
  /** The native CLI delegates permission enforcement to the client gateway. */
  readonly workspacePermissionsFollowMode?: boolean
  /** The engine accepts an immediate clarification during a running turn; any
   *  other message sent then waits for the turn's end, on every engine. */
  readonly immediateClarification?: boolean
}

// Names found in the official 1.5.20 binary, meaning inferred from the name
// until the owner's live run: the container has no keyring/D-Bus, so sign-in
// is kept in files on the Antigravity volume; the operator, not the CLI,
// decides when its version changes.
// Значения сверены с кодом agy 1.5.20: файловое хранение включает ровно "1",
// отключение автообновления — ровно "true" ("1" agy игнорирует).
const AGY_LAUNCH_ENV = { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1', AGY_CLI_DISABLE_AUTO_UPDATE: 'true' } as const
const COMMON_ADMIN = { cliUpdate: false, hooks: false, plugins: false, permissions: false } as const
/** The agy binary every Bridge process of this engine runs (chats, `agy models`,
 *  `-p` answers, the card's version probe and the console). The image sets it to
 *  the pinned install (Dockerfile): agy's own updater installs a newer agy into
 *  `~/.antigravity/bin`, and which one `agy` finds then depends on PATH order
 *  (the container's PATH has `~/.antigravity/bin` first, the server's npm start
 *  puts /usr/local/bin first). Unset: `agy` from PATH. */
export const AGY_CLI_ENV = 'BRIDGE_AGY_CLI'
export function agyCommand(env: NodeJS.ProcessEnv = process.env): string {
  return env[AGY_CLI_ENV]?.trim() || 'agy'
}
const AGY_TERMINAL = `mkdir -p "$BRIDGE_ANTIGRAVITY_HOME/.gemini/antigravity-cli" && HOME="$BRIDGE_ANTIGRAVITY_HOME" ANTIGRAVITY_APP_DATA_DIR="$BRIDGE_ANTIGRAVITY_HOME/.gemini/antigravity-cli" ${Object.entries(
  AGY_LAUNCH_ENV,
)
  .map(([key, value]) => `${key}=${value}`)
  .join(' ')} "\${${AGY_CLI_ENV}:-agy}"`
// Footer of the agy 1.5.20 TUI once its input prompt accepts typing.
export const AGY_PROMPT_READY = 'for shortcuts'
// The hints that replace it on that line while something else takes the keys
// (live 02.12): a turn and the command menu ("esc to cancel"), a panel or a
// picker ("↑/↓ Navigate … esc Exit", "↑/↓ Scroll … esc Close"). Picker
// titles are conversation text too; alternate-screen ownership is structural.
export const AGY_KEYS_ELSEWHERE = /esc to cancel|↑\/↓ (?:Navigate|Scroll)/
// Of those, the ones where arrows move a selection (menu, panel, picker).
export const AGY_KEYS_NAVIGATE = /↑\/↓ (?:Navigate|Scroll)/
// agy 1.5.20 in the Bridge image showed its prompt 0.8–1.6 s after the console
// opened (first launch of the server included); the wait allows ten times that.
// The same limit bounds agy's `authenticating` state (pty/antigravity-launch.ts).
export const AGY_STARTUP_TIMEOUT_MS = 15_000
const agyTypes = (text: string) => ({ ready: AGY_PROMPT_READY, text, timeoutMs: AGY_STARTUP_TIMEOUT_MS })
const DESCRIPTORS: { readonly [K in DashboardEngineId]: EngineDescriptor & { readonly id: K } } = {
  claude: {
    id: 'claude',
    capabilities: ENGINE_CAPABILITIES.claude,
    displayName: 'Claude',
    color: ENGINE_ICONS.claude.color,
    icon: { paths: ENGINE_ICONS.claude.paths },
    console: {
      title: 'Claude Code CLI',
      commands: [
        { label: 'Claude', icon: 'fa-solid fa-rocket', launch: 'interactive' },
        { label: 'Resume', icon: 'fa-solid fa-rotate-left', launch: 'resume' },
        {
          label: 'Auth Status',
          icon: 'fa-solid fa-circle-check',
          launch: 'status',
        },
        { label: 'Usage', icon: 'fa-solid fa-chart-pie', launch: 'usage' },
        { label: 'Login', icon: 'fa-solid fa-right-to-bracket', launch: 'login' },
        {
          label: 'Logout',
          icon: 'fa-solid fa-right-from-bracket',
          launch: 'logout',
        },
      ],
    },
    terminal: {
      interactive: shellCommand('claude --dangerously-skip-permissions'),
      resume: shellCommand('claude --dangerously-skip-permissions --resume'),
      status: shellCommand('claude --dangerously-skip-permissions auth status'),
      usage: shellCommand('claude --dangerously-skip-permissions /usage'),
      login: shellCommand('claude --dangerously-skip-permissions /login'),
      logout: shellCommand('claude --dangerously-skip-permissions /logout'),
    },
    loginCommand: 'login',
    accountSource: 'dashboard-account',
    pricing: 'anthropic',
    cli: {
      command: 'claude',
      args: ['--version'],
      invocation: async () => {
        const { claudeInvocation } = await import('../pty/dev-cli')
        const cli = claudeInvocation(['--version'])
        return { ...cli, shell: process.platform === 'win32' && cli.command === 'claude.cmd' }
      },
    },
    driver: claudeCardDriver,
    network: claudeNetwork,
    mcpToolPrefix: 'mcp__user-tools__',
    runtimeText: CLAUDE_RUNTIME_TEXT,
    userComponents: 'native',
    chat: {
      hasConsole: true,
      supportsUserCommands: true,
      icon: 'fa-gem',
      newChats: 'New chats run Claude Code',
      slashCommands: SLASH_COMMANDS,
      cliName: 'Claude Code',
      modes: 'session',
      reportsEffort: false,
      consoleModeHint:
        'At the idle prompt, use Shift+Tab for Manual, Accept edits, Plan and any extra modes enabled by Claude Code.',
      consoleWaitsForOutput: false,
      saysNoPlanLimits: false,
    },
    runnable: true,
    admin: {
      ...COMMON_ADMIN,
      login: 'terminal',
      models: 'history',
      quotas: 'available',
      usage: 'available',
      settings: 'shared',
    },
  },
  codex: {
    id: 'codex',
    capabilities: ENGINE_CAPABILITIES.codex,
    displayName: 'ChatGPT',
    color: ENGINE_ICONS.codex.color,
    icon: { paths: ENGINE_ICONS.codex.paths },
    console: {
      title: 'Codex CLI',
      commands: [
        { label: 'ChatGPT', icon: 'fa-solid fa-rocket', launch: 'interactive' },
        { label: 'Resume', icon: 'fa-solid fa-rotate-left', launch: 'resume' },
        { label: 'Auth Status', icon: 'fa-solid fa-circle-check', launch: 'status' },
        {
          label: 'Usage',
          icon: 'fa-solid fa-chart-pie',
          launch: 'usage',
          notice: 'Type /status in the Codex TUI to see account usage and limits.',
        },
        { label: 'Login', icon: 'fa-solid fa-right-to-bracket', account: 'login' },
        { label: 'Logout', icon: 'fa-solid fa-right-from-bracket', account: 'logout' },
      ],
    },
    loginCommand: null,
    terminal: Object.fromEntries(
      ['interactive', 'resume', 'status', 'usage'].map((command) => [
        command,
        async () => (await import('./codex-admin-driver')).launchCodexTerminal(command),
      ]),
    ),
    accountDriver: {
      status: async (fresh) => (await import('./codex-admin-driver')).codexAccountDriver.status(fresh),
      login: async () => (await import('./codex-admin-driver')).codexAccountDriver.login(),
      logout: async () => (await import('./codex-admin-driver')).codexAccountDriver.logout(),
      cancel: async () => (await import('./codex-admin-driver')).codexAccountDriver.cancel(),
      limits: async (fresh) => (await import('./codex-admin-driver')).codexAccountDriver.limits(fresh),
    },
    accountSource: null,
    pricing: 'openai',
    cli: {
      command: 'codex',
      args: ['--version'],
      status: async (fresh) => (await import('../codex/codex-runtime')).codexRuntime().availability({ fresh }),
    },
    driver: codexCardDriver,
    network: codexNetwork,
    mcpToolPrefix: 'mcp__bridge__',
    runtimeText: { cli: 'Codex', settingsHome: '~/.codex' },
    userComponents: 'bridge-text',
    chat: {
      supportsUserCommands: true,
      hasConsole: true,
      icon: 'fa-robot',
      newChats: 'New chats run ChatGPT through Codex',
      cliName: 'Codex',
      slashCommands: CODEX_CHAT_COMMANDS,
      modes: 'collaboration',
      // codex's turn/steer (pty/codex-held-submissions.ts).
      immediateClarification: true,
      reportsEffort: true,
      consoleModeHint: null,
      // The chat runs on codex's app-server: its console shows output only
      // once the engine writes some.
      consoleWaitsForOutput: true,
      saysNoPlanLimits: true,
    },
    runnable: true,
    admin: {
      ...COMMON_ADMIN,
      login: 'device-code',
      models: 'catalog',
      quotas: 'available',
      usage: 'available',
      settings: 'shared',
    },
  },
  antigravity: {
    id: 'antigravity',
    capabilities: ENGINE_CAPABILITIES.antigravity,
    displayName: 'Antigravity',
    color: ENGINE_ICONS.antigravity.color,
    icon: { paths: ENGINE_ICONS.antigravity.paths },
    console: {
      title: 'Antigravity CLI',
      // agy 1.5.20 has usage and logout only as slash commands of its TUI (a
      // slash command given on the command line is sent to the model as a
      // prompt), so those actions open the CLI and type the command at its prompt.
      commands: [
        { label: 'Antigravity', icon: 'fa-solid fa-rocket', launch: 'interactive' },
        { label: 'Resume', icon: 'fa-solid fa-rotate-left', launch: 'resume' },
        { label: 'Auth Status', icon: 'fa-solid fa-circle-check', launch: 'status' },
        { label: 'Usage', icon: 'fa-solid fa-chart-pie', launch: 'usage' },
        { label: 'Models', icon: 'fa-solid fa-list', launch: 'models' },
        { label: 'Login', icon: 'fa-solid fa-right-to-bracket', launch: 'interactive' },
        { label: 'Logout', icon: 'fa-solid fa-right-from-bracket', launch: 'logout' },
      ],
    },
    // The administrator signs the server's shared Google account in from the
    // dashboard console (chats never do): the interactive CLI in the shared
    // home (BRIDGE_ANTIGRAVITY_HOME, set by terminal-env.ts) with the same
    // launch settings as sessions; agy has no separate login subcommand.
    loginCommand: 'interactive',
    terminal: {
      interactive: shellCommand(AGY_TERMINAL),
      resume: shellCommand(`${AGY_TERMINAL} --continue`),
      models: shellCommand(`${AGY_TERMINAL} models`),
      usage: shellCommand(AGY_TERMINAL, agyTypes('/usage')),
      logout: shellCommand(AGY_TERMINAL, agyTypes('/logout')),
      // Token file metadata only, like the card's probe; never its content.
      status: shellCommand(
        'f="$BRIDGE_ANTIGRAVITY_HOME/.gemini/antigravity-cli/antigravity-oauth-token"; if [ -s "$f" ]; then echo "Antigravity: signed in (token written $(date -r "$f" "+%Y-%m-%d %H:%M"))"; else echo "Antigravity: not signed in"; fi',
      ),
    },
    accountSource: null,
    // Gemini models at Gemini API list prices, Claude models at Anthropic's
    // (shared/gemini-pricing.ts); the Google account's plan bills them.
    pricing: 'google',
    cli: {
      command: 'agy',
      args: ['--version'],
      env: AGY_LAUNCH_ENV,
      // The agy chats run — the pinned binary (BRIDGE_AGY_CLI), not whichever
      // `agy` PATH finds first; the dev harness's fake agy, as Claude's probe.
      invocation: async () => {
        const cli = (await import('../pty/antigravity-catalog')).antigravityCli()
        return { command: cli.command, args: [...cli.prefix, '--version'], shell: cli.command === 'agy.cmd' }
      },
    },
    driver: antigravityCardDriver,
    network: antigravityNetwork,
    // The `bridge` server of the session's .agents/mcp_config.json (pty/antigravity-launch.ts):
    // agy 1.5.20 names its tools `mcp_<server>_<tool>` (single underscores).
    mcpToolPrefix: 'mcp_bridge_',
    runtimeText: { cli: 'Antigravity CLI', settingsHome: '~/.gemini' },
    userComponents: 'bridge-text',
    chat: {
      supportsUserCommands: true,
      hasConsole: true,
      icon: 'fa-rocket',
      newChats: 'New chats run the Antigravity CLI',
      cliName: 'Antigravity CLI',
      modes: 'session',
      workspacePermissionsFollowMode: true,
      immediateClarification: true,
      slashCommands: ANTIGRAVITY_CHAT_COMMANDS,
      reportsEffort: true,
      consoleModeHint: null,
      consoleWaitsForOutput: false,
      saysNoPlanLimits: false,
    },
    runnable: true,
    // Off until the owner's live verification of the real CLI (PR "Live
    // verification" list); an administrator enables it on the dashboard.
    defaultEnabled: false,
    admin: {
      ...COMMON_ADMIN,
      login: 'terminal',
      models: 'catalog',
      quotas: 'available',
      usage: 'pending',
      settings: 'pending',
    },
  },
}

/** One inventory for admin cards and accounting filters, including staged engines. */
export const ADMIN_ENGINES: readonly EngineDescriptor[] = Object.freeze(Object.values(DESCRIPTORS))
/** Registered engines, in the order fallbacks consider them. */
export const AGENT_ENGINES: readonly AgentEngineId[] = Object.freeze(
  ADMIN_ENGINES.filter((engine) => engine.runnable).map((engine) => engine.id as AgentEngineId),
)
/** Engine of data that records none (written before engines were recorded). */
export const LEGACY_AGENT_ENGINE: AgentEngineId = 'claude'
/** Main agent of a user who has not chosen one. */
export const DEFAULT_AGENT_ENGINE: AgentEngineId = 'claude'

export function isAgentEngineId(value: unknown): value is AgentEngineId {
  return isDashboardEngineId(value) && DESCRIPTORS[value].runnable
}

export function isDashboardEngineId(value: unknown): value is DashboardEngineId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(DESCRIPTORS, value)
}

export function engineDescriptor(engine: DashboardEngineId): EngineDescriptor {
  return DESCRIPTORS[engine]
}

export function engineDisplayName(engine: AgentEngineId): string {
  return DESCRIPTORS[engine].displayName
}

/** A Bridge gateway tool as `target` calls it, from the name any engine's
 *  transcript recorded (every engine calls the same gateway, only the MCP
 *  prefix differs); null when `name` is not a gateway tool. */
export function gatewayToolFor(name: string, target: AgentEngineId): string | null {
  for (const engine of ADMIN_ENGINES) {
    const prefix = engine.mcpToolPrefix
    if (prefix && name.startsWith(prefix) && name.length > prefix.length)
      return `${DESCRIPTORS[target].mcpToolPrefix}${name.slice(prefix.length)}`
  }
  return null
}

export type ParsedEngineId =
  { kind: 'absent' } | { kind: 'known'; engine: AgentEngineId } | { kind: 'unknown'; value: string }

export function parseEngineId(value: unknown): ParsedEngineId {
  if (value === undefined || value === null) return { kind: 'absent' }
  if (isAgentEngineId(value)) return { kind: 'known', engine: value }
  return { kind: 'unknown', value: printable(value) }
}

/** Bounded, single-line form of a foreign value for messages and logs. */
function printable(value: unknown): string {
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value))
  return text.replace(/[\x00-\x1f\x7f]/g, '?').slice(0, 64)
}

export class UnknownEngineError extends Error {
  constructor(readonly engine: string) {
    super(`Unknown agent engine "${engine}"; this Bridge server runs ${AGENT_ENGINES.join(', ')}`)
    this.name = 'UnknownEngineError'
  }
}

/** An engine a client asks for: none (older clients send no engine), a
 *  registered one, or — for any other value — UnknownEngineError. */
export function requestedEngine(value: unknown): AgentEngineId | undefined {
  const parsed = parseEngineId(value)
  if (parsed.kind === 'unknown') throw new UnknownEngineError(parsed.value)
  return parsed.kind === 'known' ? parsed.engine : undefined
}

/** The engine of stored data: absent means legacy Claude, unknown throws. */
export function engineOrLegacy(value: unknown): AgentEngineId {
  const parsed = parseEngineId(value)
  if (parsed.kind === 'known') return parsed.engine
  if (parsed.kind === 'absent') return LEGACY_AGENT_ENGINE
  throw new UnknownEngineError(parsed.value)
}
