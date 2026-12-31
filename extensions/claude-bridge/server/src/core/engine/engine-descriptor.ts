// What an engine tells the rest of the server about itself. Each engine's own
// facts: claude-descriptor.ts, codex-descriptor.ts, antigravity-descriptor.ts.
import type { EngineCapabilities } from '@kamin/bridge-contracts/engine-capabilities'
import type { PricingTable } from '@kamin/bridge-contracts/engine-pricing'
import type {
  DashboardEngine,
  DashboardEngineId,
  EngineAdminCapabilities,
  EngineCliStatus,
} from '@kamin/bridge-contracts/dashboard-engines'
import type { EngineAccountDriver, EngineAdminDriver, EngineTerminalLaunch } from './admin-driver'
import type { McpToolNaming } from './mcp-tool-naming'
import type { EngineNetworkDriver } from './network-endpoints'
import type { EngineRuntimeText } from '../pty/runtime-settings-context'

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
  /** Price table of the engine's usage (@kamin/bridge-contracts/engine-pricing). */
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
  /** How the engine's model names Bridge's MCP tools (codex: by server, codex/bridge-servers.ts). */
  readonly mcpTool: McpToolNaming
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
  readonly consoleLogOnly?: boolean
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

/** What no engine offers on its card. */
export const COMMON_ADMIN = { cliUpdate: false, hooks: false, plugins: false, permissions: false } as const
