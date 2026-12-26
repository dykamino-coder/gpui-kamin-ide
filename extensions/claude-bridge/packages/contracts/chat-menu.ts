/** The chat's "/" menu is the engine's own command table (engines.ts
 *  chat.slashCommands: what the chat's engine runs, with Bridge's prompt
 *  commands) less the commands that administer the CLI or its terminal. One
 *  rule for every engine: a name here is never a chat command, whichever engine
 *  declares it; the engine still runs it from its terminal. */
const TERMINAL_ONLY = new Set([
  // The account and the installation.
  'login',
  'logout',
  'upgrade',
  'passes',
  'privacy-settings',
  'rate-limit-options',
  'usage-credits',
  'install-github-app',
  'install-slack-app',
  'web-setup',
  'doctor',
  'feedback',
  'bug',
  'think-back',
  // The CLI's settings and the terminal it draws in.
  'config',
  'settings',
  'output-style',
  'keybindings',
  'statusline',
  'terminal-setup',
  'theme',
  'color',
  'title',
  'vim',
  'exit',
  'quit',
  // Other apps and devices.
  'ide',
  'chrome',
  'desktop',
  'mobile',
  'voice',
  'record',
  'remote-control',
  'remote-env',
  'teleport',
  'session',
])

/** Whether a command of an engine's table belongs to the chat's menu. */
export function chatMenuCommand(name: string): boolean {
  return !TERMINAL_ONLY.has(name.replace(/^\//, '').toLowerCase())
}

/** An engine's command table as its chat menu, in the table's order. */
export function chatMenu<T extends { name: string }>(table: readonly T[]): T[] {
  return table.filter((command) => chatMenuCommand(command.name))
}
