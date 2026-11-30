// ============================================================================
// Registry of runnable and staged engines administered by this Bridge server.
//
// Engine tables built here (names, capabilities, tool prefixes) are keyed by DashboardEngineId,
// so the compiler reports a registered engine missing from them. That holds
// only for such tables: a branch like `engine === 'codex' ? … : …` elsewhere
// still sends a newly registered engine down the other branch unnoticed.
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
import type {
  DashboardEngine,
  DashboardEngineId,
  EngineAdminCapabilities,
  EngineCliStatus,
} from '../../shared/dashboard-engines'

export interface EngineDescriptor {
  readonly id: DashboardEngineId
  readonly runnable: boolean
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
  readonly pricing: 'anthropic' | 'openai' | 'unpriced'
  readonly cli: {
    readonly command: string
    readonly args: readonly string[]
    readonly invocation?: () => Promise<{ command: string; args: string[]; shell?: boolean }>
    readonly status?: (fresh: boolean) => Promise<EngineCliStatus>
    /** Launch settings of every process of this CLI (version probe and sessions). */
    readonly env?: Readonly<Record<string, string>>
  }
  readonly account?: (fresh: boolean) => Promise<DashboardEngine['account']>
  /** How the engine's model calls Bridge's MCP tools: `<prefix><tool>`. Claude
   *  reads the `user-tools` server of its .mcp.json (pty/session-settings.ts),
   *  codex the `bridge` server of its thread config (codex/config-toml.ts). */
  readonly mcpToolPrefix: string
  /** Whether a runnable engine starts enabled before an administrator chooses
   *  (engine-enablement.ts). Default true; a runnable engine still awaiting
   *  live verification starts disabled. */
  readonly defaultEnabled?: boolean
}

// Names found in the official 1.5.20 binary, meaning inferred from the name
// until the owner's live run: the container has no keyring/D-Bus, so sign-in
// is kept in files on the Antigravity volume; the operator, not the CLI,
// decides when its version changes.
const AGY_LAUNCH_ENV = { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1', AGY_CLI_DISABLE_AUTO_UPDATE: '1' } as const
const COMMON_ADMIN = { cliUpdate: false, hooks: false, plugins: false, permissions: false } as const
const AGY_TERMINAL = `mkdir -p "$BRIDGE_ANTIGRAVITY_HOME/.gemini/antigravity-cli" && HOME="$BRIDGE_ANTIGRAVITY_HOME" ANTIGRAVITY_APP_DATA_DIR="$BRIDGE_ANTIGRAVITY_HOME/.gemini/antigravity-cli" ${Object.entries(
  AGY_LAUNCH_ENV,
)
  .map(([key, value]) => `${key}=${value}`)
  .join(' ')} agy`
const DESCRIPTORS: { readonly [K in DashboardEngineId]: EngineDescriptor & { readonly id: K } } = {
  claude: {
    id: 'claude',
    displayName: 'Claude',
    color: 'var(--accent-orange)',
    icon: { paths: ['M12 2v20M2 12h20M5 5l14 14M5 19L19 5M8 3l8 18M3 8l18 8M3 16l18-8M8 21l8-18'] },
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
    account: async (fresh) => {
      const { claudeAuth } = await import('./engine-auth')
      return { loggedIn: (await claudeAuth().status({ fresh })).loggedIn, error: null }
    },
    mcpToolPrefix: 'mcp__user-tools__',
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
    displayName: 'ChatGPT',
    color: 'var(--accent-green)',
    icon: {
      paths: [
        'M12 3a5 5 0 0 1 5 5v8l-5 3-5-3V8a5 5 0 0 1 5-5Z',
        'M4.2 7.5a5 5 0 0 1 6.8-1.8l7 4v5.8l-5 2.9-7-4a5 5 0 0 1-1.8-6.9Z',
        'M4.2 16.5a5 5 0 0 1 1.8-6.9l7-4 5 2.9v5.8l-7 4a5 5 0 0 1-6.8-1.8Z',
      ],
    },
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
    account: async (fresh) => {
      const status = await (await import('../codex/codex-runtime')).codexRuntime().accountStatus({ fresh })
      return { loggedIn: status.checkFailed ? null : status.loggedIn, error: status.error?.message ?? null }
    },
    mcpToolPrefix: 'mcp__bridge__',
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
    displayName: 'Antigravity',
    color: 'var(--accent-blue)',
    icon: { paths: ['M4 20 12 3l8 17M7 14h10M3 21c5-4 13-4 18 0'] },
    console: {
      title: 'Antigravity CLI',
      commands: [{ label: 'Antigravity', icon: 'fa-solid fa-rocket', launch: 'interactive' }],
    },
    // The administrator signs the server's shared Google account in from the
    // dashboard console (chats never do): the interactive CLI in the shared
    // home (BRIDGE_ANTIGRAVITY_HOME, set by terminal-env.ts) with the same
    // launch settings as sessions; agy has no separate login subcommand.
    loginCommand: 'interactive',
    terminal: { interactive: shellCommand(AGY_TERMINAL) },
    accountSource: null,
    pricing: 'unpriced',
    cli: { command: 'agy', args: ['--version'], env: AGY_LAUNCH_ENV },
    account: async (fresh) => {
      const { antigravityAccount } = await import('../pty/antigravity-home')
      return antigravityAccount(fresh)
    },
    // The `bridge` server of the session's .agents/mcp_config.json (pty/antigravity-launch.ts).
    mcpToolPrefix: 'mcp__bridge__',
    runnable: true,
    // Off until the owner's live verification of the real CLI (PR "Live
    // verification" list); an administrator enables it on the dashboard.
    defaultEnabled: false,
    admin: {
      ...COMMON_ADMIN,
      login: 'terminal',
      models: 'pending',
      quotas: 'pending',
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
