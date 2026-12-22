/** An agent's tool limit, as Bridge tool names: `allow` absent means every tool. */
export interface ToolLimit {
  allow?: string[]
  deny: string[]
}

/** `Read, Bash(git *)` or a YAML list → Bridge tool names. A specifier stands for
 *  the whole tool, as in Claude. Throws when the field is neither: a limit is not
 *  guessed at. */
export function agentToolNames(value: unknown, field: string, prefixes: readonly string[]): string[] | undefined {
  if (value === undefined || value === null) return undefined
  const entries = typeof value === 'string' ? splitTools(value) : Array.isArray(value) ? value : undefined
  if (!entries || entries.some((entry) => typeof entry !== 'string'))
    throw new Error(`${field} must be a comma-separated string or a list of tool names`)
  return (entries as string[])
    .map((entry) => entry.replace(/\(.*$/s, '').trim())
    .map((entry) => entry.slice(prefixes.find((prefix) => entry.startsWith(prefix))?.length ?? 0))
    .filter(Boolean)
}

/** Commas and spaces separate tools, except inside a specifier. */
function splitTools(value: string): string[] {
  let text = value
  while (/\([^()]*\)/.test(text)) text = text.replace(/\([^()]*\)/g, '')
  return text.split(/[,\s]+/)
}
