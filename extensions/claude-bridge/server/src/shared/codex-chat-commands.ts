import { withBridgePrompts, type ChatCommandEntry } from './bridge-prompt-commands'

/** Commands handled by the Codex chat driver (session-codex.ts), rather than
 * sent to the model as prompts. Each one runs through app-server as the Claude
 * CLI runs its own. Bridge's prompt commands follow (`prompt: true`). */
export const CODEX_CHAT_COMMANDS: readonly ChatCommandEntry[] = withBridgePrompts([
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
])
