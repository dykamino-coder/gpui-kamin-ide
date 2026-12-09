import { chatMenu } from '../../server/src/shared/chat-menu'
import type { AgentEngineInfo } from './types'

export interface SlashCommand {
  name: string
  description: string
  /** A user command the engine's own command of that name hides: why. */
  shadowed?: string
}

interface SkillRow {
  name: string
  source?: string
  description?: string
  displayName?: string
  argumentHint?: string
}

export function skillCommands(list: SkillRow[]): SlashCommand[] {
  interface Raw {
    name: string
    source: string
    description: string
    displayName?: string
    argumentHint?: string
  }
  const raws: Raw[] = list.map((s: SkillRow) => ({
    name: String(s.name),
    source: typeof s.source === 'string' ? s.source : 'user',
    description: s.description || '',
    displayName: typeof s.displayName === 'string' ? s.displayName : undefined,
    argumentHint: typeof s.argumentHint === 'string' ? s.argumentHint : undefined,
  }))

  return raws.map((r) => {
    const isPlugin = r.source.startsWith('plugin:')
    const pluginName = isPlugin ? r.source.slice('plugin:'.length) : ''
    // Use the same stable identity as the published catalog and executor.
    const slashName = `/${isPlugin ? `${pluginName}:` : ''}${r.name}`
    let description = isPlugin ? `(${pluginName}) ${r.description || 'Plugin skill'}` : r.description || 'User skill'
    if (r.argumentHint) description += ` (${r.argumentHint})`
    return { name: slashName, description }
  })
}

/** The conversation menu: what the chat's engine runs (its command table with
 *  descriptions, Bridge's prompt commands included), less the CLI's own
 *  administration (server shared/chat-menu.ts), then the user's commands.
 *  A user command named like one of the engine's own commands is not run (the
 *  engine's command wins, as in Claude Code): it stays listed, last and marked,
 *  so the user sees why, but it is not offered for insertion. */
export function chatCommands(info: AgentEngineInfo, skills: SlashCommand[] = []): SlashCommand[] {
  const table = info.slashCommands ?? []
  const engineOwn = new Set(table.map((command) => command.name))
  const user = info.supportsUserCommands ? skills : []
  return [
    ...chatMenu(table).map(({ name, description }) => ({ name, description })),
    ...user.filter((command) => !engineOwn.has(command.name)),
    ...user
      .filter((command) => engineOwn.has(command.name))
      .map((command) => ({
        ...command,
        shadowed: `Your command is not run: ${info.name} runs its own ${command.name}`,
      })),
  ]
}

/** The same catalog and user commands displayed by the conversation's menu. */
export function sessionHelp(commands: SlashCommand[]): string {
  return [
    'Conversation commands',
    ...commands.map(
      (command) => `${command.name} — ${command.description}${command.shadowed ? ` (${command.shadowed})` : ''}`,
    ),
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
