/** Slash commands may be namespaced; a slash-prefixed path is ordinary text. */
export const TERMINAL_COMMAND = /^\s*\/([A-Za-z][\w:-]*)(?:\s+([\s\S]*))?$/

export function parseTerminalCommand(text: string): { name: string; argument: string } | undefined {
  const match = TERMINAL_COMMAND.exec(text)
  return match ? { name: match[1]!.toLowerCase(), argument: match[2]?.split('\n')[0]?.trim() ?? '' } : undefined
}
