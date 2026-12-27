// Shared registry and offline client catalog from interactive /help in Antigravity CLI 1.5.20.
// Aliases shown by that panel remain discoverable in the chat composer too.
import { withBridgePrompts } from './bridge-prompt-commands.js'

const commands: readonly [string, string][] = [
  ['add-dir', 'Add a directory to the workspace'],
  ['agents', 'List available custom agents'],
  ['artifact', 'View and review artifacts'],
  ['btw', 'Ask a side question without interrupting the current task'],
  ['changelog', 'Show release notes'],
  ['clear', 'Clear the conversation and start a new one'],
  ['codesearch', 'Search code in the workspace'],
  ['config', 'Open settings'],
  ['context', 'Visualize context usage'],
  ['copy', 'Copy the last planner response'],
  ['credits', 'Show remaining credits'],
  ['diff', 'View uncommitted and per-turn changes'],
  ['effort', 'Choose reasoning effort'],
  ['exit', 'Exit the CLI'],
  ['feedback', 'Send feedback'],
  ['fork', 'Branch the current conversation'],
  ['help', 'Show commands and keybindings'],
  ['hooks', 'Configure tool event hooks'],
  ['keybindings', 'Customize keybindings'],
  ['logout', 'Sign out of the CLI'],
  ['mcp', 'Manage MCP servers'],
  ['model', 'Choose a model'],
  ['open', 'Open a file or view opened and edited files'],
  ['permissions', 'Manage tool permissions'],
  ['plugin', 'Manage plugins'],
  ['projects', 'Create and edit projects'],
  ['record', 'Dictate a prompt'],
  ['remote-control', 'Turn on remote control'],
  ['rename', 'Rename the conversation'],
  ['resume', 'Browse and resume past conversations'],
  ['rewind', 'Return to a previous message'],
  ['skills', 'List available skills'],
  ['statusline', 'Toggle the status line'],
  ['tasks', 'View background tasks'],
  ['thinking', 'Toggle streaming of full model thinking'],
  ['title', 'Set the terminal title'],
  ['usage', 'Show model quotas'],
  ['voice', 'Dictate or talk to the agent'],
  ['goal', 'Run until a goal is complete'],
  ['compact', 'Summarize and compact the conversation'],
  ['schedule', 'Schedule recurring instructions'],
  ['browser', 'Run browser tasks'],
  ['plan', 'Plan carefully before executing a task'],
  ['grill-me', 'Interview to align on a plan'],
  ['teamwork', 'Work with a team of agents'],
  ['learn', 'Reflect on successes and corrections'],
  ['boost', 'Boost the multi-agent orchestrator'],
  ['agy-customizations', 'Guide to customizations'],
  ['antigravity-guide', 'Quick reference guide'],
  ['run-workflow', 'Write and run a dynamic workflow'],
  ['swarm', 'Preview the quota-heavy swarm'],
]
const aliases: Readonly<Record<string, readonly string[]>> = {
  clear: ['new'],
  codesearch: ['cs', 'search'],
  config: ['settings'],
  exit: ['quit'],
  fork: ['branch'],
  resume: ['switch', 'conversation'],
  rewind: ['undo'],
  usage: ['quota'],
}

const completions = { clear: 'clear', resume: 'resume', rewind: 'rewind', compact: 'compact' } as const

/** The catalog, navigation parser and receipt observer share one operation. */
export const ANTIGRAVITY_COMMAND_OPERATIONS = commands.map(([name, description]) => ({
  name,
  description,
  spellings: [name, ...(aliases[name] ?? []), ...(name === 'clear' ? ['reset'] : [])],
  completion: completions[name as keyof typeof completions],
}))

export function antigravityCommandOperation(name: string) {
  return ANTIGRAVITY_COMMAND_OPERATIONS.find((operation) => operation.spellings.includes(name.toLowerCase()))
}

export const ANTIGRAVITY_TERMINAL_COMMANDS = Object.fromEntries(
  ANTIGRAVITY_COMMAND_OPERATIONS.flatMap((operation) =>
    operation.completion ? operation.spellings.map((name) => [name, operation.completion!]) : [],
  ),
)

/** agy's own commands, then Bridge's prompt commands it does not have. */
export const ANTIGRAVITY_CHAT_COMMANDS = withBridgePrompts(
  ANTIGRAVITY_COMMAND_OPERATIONS.flatMap((operation) =>
    operation.spellings
      .filter((name) => name !== 'reset')
      .map((name) => ({ name: `/${name}`, description: operation.description })),
  ),
)
