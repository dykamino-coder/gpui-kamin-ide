import { withBridgePrompts, type ChatCommandEntry } from './bridge-prompt-commands.js'

/** Commands handled by the Codex chat driver (session-codex.ts), rather than
 * sent to the model as prompts. Each one runs through app-server as the Claude
 * CLI runs its own. Bridge's prompt commands follow (`prompt: true`). */
export const CODEX_CHAT_COMMANDS: readonly ChatCommandEntry[] = withBridgePrompts([
  { name: '/help', description: 'Show the commands of this chat' },
  { name: '/model', description: 'Show the model, or set it for the next turns: /model <id>' },
  { name: '/status', description: 'Show the account, model and effort of this chat' },
  { name: '/compact', description: 'Compact conversation context' },
  { name: '/rename', description: 'Rename the conversation' },
  { name: '/clear', description: 'Start a new conversation in this chat' },
  { name: '/new', description: 'Start a new conversation in this chat' },
  { name: '/resume', description: 'Resume another conversation of this chat' },
  { name: '/plan', description: 'Switch to Plan mode; with a request, plan it' },
  { name: '/review', description: 'Review uncommitted changes; with instructions, review by them' },
  { name: '/mcp', description: 'List MCP servers and their status' },
  { name: '/skills', description: 'List available skills' },
  { name: '/cost', description: 'Show the estimated cost of this conversation' },
  { name: '/branch', description: 'Branch this conversation here and continue on the branch' },
  { name: '/hooks', description: 'List the hooks of this chat' },
  { name: '/goal', description: 'Not available: codex goals are off in Bridge' },
  { name: '/memory', description: 'Not available: codex memories are off in Bridge' },
  { name: '/plugin', description: 'Not available here: use Customize → Plugins' },
])
