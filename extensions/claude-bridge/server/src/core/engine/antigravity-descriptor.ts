// Antigravity, as Bridge registers it (engines.ts).
import { ANTIGRAVITY_CHAT_COMMANDS } from '@kamin/bridge-contracts/antigravity-chat-commands'
import { ENGINE_CAPABILITIES } from '@kamin/bridge-contracts/engine-capabilities'
import { ENGINE_ICONS } from '@kamin/bridge-contracts/engine-icons'
import { shellCommand } from './admin-driver'
import { agyAccountCommand } from './antigravity-admin-command'
import { AGY_LAUNCH_ENV, AGY_TERMINAL, agyTypes } from './antigravity-cli'
import { antigravityCardDriver } from './card-drivers'
import { COMMON_ADMIN, type EngineDescriptor } from './engine-descriptor'
import { prefixNaming } from './mcp-tool-naming'
import { antigravityNetwork } from './network-endpoints'
import { ANTIGRAVITY_RUNTIME_TEXT } from '../pty/runtime-settings-context'

export const ANTIGRAVITY_DESCRIPTOR: EngineDescriptor & { readonly id: 'antigravity' } = {
  id: 'antigravity',
  capabilities: ENGINE_CAPABILITIES.antigravity,
  displayName: 'Antigravity',
  color: ENGINE_ICONS.antigravity.color,
  icon: { paths: ENGINE_ICONS.antigravity.paths },
  console: {
    title: 'Antigravity CLI',
    commands: [
      { label: 'Antigravity', icon: 'fa-solid fa-rocket', launch: 'interactive' },
      { label: 'Resume', icon: 'fa-solid fa-rotate-left', launch: 'resume' },
      { label: 'Auth Status', icon: 'fa-solid fa-circle-check', launch: 'status' },
      { label: 'Usage', icon: 'fa-solid fa-chart-pie', launch: 'usage' },
      { label: 'Models', icon: 'fa-solid fa-list', launch: 'models' },
      { label: 'Login', icon: 'fa-solid fa-right-to-bracket', launch: 'login' },
      { label: 'Logout', icon: 'fa-solid fa-right-from-bracket', launch: 'logout' },
    ],
  },
  // The administrator signs the server's shared Google account in from the
  // dashboard console (chats never do): the interactive CLI in the shared
  // home (BRIDGE_ANTIGRAVITY_HOME, set by terminal-env.ts) with manual code entry
  // so the server never tries to launch a browser.
  loginCommand: 'login',
  terminal: {
    interactive: shellCommand(AGY_TERMINAL),
    resume: shellCommand(`${AGY_TERMINAL} --continue`),
    models: shellCommand(`${AGY_TERMINAL} models`),
    usage: shellCommand(AGY_TERMINAL, agyTypes('/usage')),
    login: agyAccountCommand(`${AGY_TERMINAL} login --no-browser`, 'login'),
    logout: agyAccountCommand(`${AGY_TERMINAL} logout`, 'logout'),
    status: agyAccountCommand(`${AGY_TERMINAL} login --status`, 'status'),
  },
  accountSource: null,
  // Gemini models at Gemini API list prices, Claude models at Anthropic's
  // (@kamin/bridge-contracts/gemini-pricing); the Google account's plan bills them.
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
  // The `bridge` server of the session's .agents/mcp_config.json (pty/antigravity-workspace.ts):
  // agy 1.5.20 names its tools `mcp_<server>_<tool>` (single underscores).
  mcpTool: prefixNaming('mcp_bridge_', 'bridge'),
  runtimeText: ANTIGRAVITY_RUNTIME_TEXT,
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
}
