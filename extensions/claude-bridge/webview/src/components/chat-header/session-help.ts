import type { SlashCommand } from './slash-commands'

/** The same catalog and user commands displayed by the conversation's menu. */
export function sessionHelp(commands: SlashCommand[]): string {
  return [
    'Conversation commands',
    ...commands.map(command => `${command.name} — ${command.description}`),
    '',
    'Chat keys',
    'Enter — send; Shift+Enter — new line',
    '↑ / ↓ — select a command; Tab / Enter — insert the selected command',
    'Esc — close the command menu',
    '',
    'Source: conversation command menu (CLI commands and installed user commands).',
    'Open the terminal for interactive CLI help and terminal key bindings.',
  ].join('\n')
}
