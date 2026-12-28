// Claude Code, as Bridge registers it (engines.ts).
import { SLASH_COMMANDS } from '@kamin/bridge-contracts/claude-chat-commands'
import { ENGINE_CAPABILITIES } from '@kamin/bridge-contracts/engine-capabilities'
import { ENGINE_ICONS } from '@kamin/bridge-contracts/engine-icons'
import { shellCommand } from './admin-driver'
import { claudeCardDriver } from './card-drivers'
import { COMMON_ADMIN, type EngineDescriptor } from './engine-descriptor'
import { prefixNaming } from './mcp-tool-naming'
import { claudeNetwork } from './network-endpoints'
import { CLAUDE_RUNTIME_TEXT } from '../pty/runtime-settings-context'

export const CLAUDE_DESCRIPTOR: EngineDescriptor & { readonly id: 'claude' } = {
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
  mcpTool: prefixNaming('mcp__user-tools__', 'user-tools'),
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
}
