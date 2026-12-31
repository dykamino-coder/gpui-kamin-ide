// ChatGPT through Codex, as Bridge registers it (engines.ts).
import { CODEX_CHAT_COMMANDS } from '@kamin/bridge-contracts/codex-chat-commands'
import { ENGINE_CAPABILITIES } from '@kamin/bridge-contracts/engine-capabilities'
import { ENGINE_ICONS } from '@kamin/bridge-contracts/engine-icons'
import { codexCardDriver } from './card-drivers'
import { COMMON_ADMIN, type EngineDescriptor } from './engine-descriptor'
import { codexNetwork } from './network-endpoints'
import { CODEX_TOOL_NAMING } from '../codex/bridge-servers'
import { CODEX_RUNTIME_TEXT } from '../pty/runtime-settings-context'

export const CODEX_DESCRIPTOR: EngineDescriptor & { readonly id: 'codex' } = {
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
  mcpTool: CODEX_TOOL_NAMING,
  runtimeText: CODEX_RUNTIME_TEXT,
  userComponents: 'bridge-text',
  chat: {
    supportsUserCommands: true,
    hasConsole: true,
    consoleLogOnly: true,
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
}
