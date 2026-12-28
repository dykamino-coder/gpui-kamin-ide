// The list of commands under the message field: which commands fit the typed
// text, which row is current, and what Enter does with it. One rule for every
// engine; a page draws the list and carries out the answer.

export interface CommandList<Command extends { name: string }> {
  /** The field's text the list was made for. */
  typed: string
  matches: Command[]
  /** The current row, -1 in an empty list. */
  selected: number
  /** The person moved to this row with the arrow keys. */
  chosen: boolean
}

export type CommandEnter = { act: 'send' } | { act: 'complete'; name: string }

/** The last part of a plugin's command also finds it: `/env-setup` for
 *  `/plugin:tools:env-setup`. */
function fits(name: string, query: string): boolean {
  if (name.startsWith(query)) return true
  const colon = name.lastIndexOf(':')
  if (colon > 0 && `/${name.slice(colon + 1)}`.startsWith(query)) return true
  return name.includes(query.slice(1))
}

/** The list for this text, or null when it cannot be a command. A name typed
 *  in full is the current row even when longer names stand before it. A row the
 *  person chose for the same text stays theirs when the commands come anew. */
export function commandList<Command extends { name: string }>(
  typed: string, commands: Command[], before?: CommandList<Command>,
): CommandList<Command> | null {
  if (!typed.startsWith('/') || typed.includes('\n')) return null
  const query = typed.toLowerCase()
  const matches = typed === '/' ? commands : commands.filter((command) => fits(command.name.toLowerCase(), query))
  const rowOf = (name: string | undefined): number => matches.findIndex((command) => command.name === name)
  const kept = before?.chosen && before.typed === typed ? rowOf(before.matches[before.selected]?.name) : -1
  const selected = kept >= 0 ? kept : Math.max(rowOf(typed), 0)
  return { typed, matches, selected: matches.length ? selected : -1, chosen: kept >= 0 }
}

/** An arrow key: the next or the previous row, round the ends. */
export function moveInCommands<List extends CommandList<{ name: string }>>(list: List, step: 1 | -1): List {
  const { length } = list.matches
  if (!length) return list
  const from = list.selected < 0 && step < 0 ? 0 : list.selected
  return { ...list, selected: (from + step + length) % length, chosen: true }
}

/** Enter with the list open. A name typed in full is sent at once, arguments or
 *  not, as in Claude's console; the pointer resting on another row does not
 *  change that, only the arrow keys do. A part of a name is completed. */
export function enterInCommands(list: CommandList<{ name: string }>): CommandEnter | null {
  const row = list.matches[list.selected]
  if (!row) return null
  const whole = list.matches.some((command) => command.name === list.typed)
  if (whole && (!list.chosen || row.name === list.typed)) return { act: 'send' }
  return { act: 'complete', name: row.name }
}
