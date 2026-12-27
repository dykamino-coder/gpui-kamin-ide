import type { McpToolNaming } from './mcp-tool-naming'

/** An agent's tool limit, as Bridge tool names: `allow` absent means every tool. */
export interface ToolLimit {
  allow?: string[]
  deny: string[]
}

/** `Read, Bash(git *)` or a YAML list → Bridge tool names, whichever of `namings`
 *  an entry is written in. A specifier stands for the whole tool, as in Claude. Throws when the field is neither: a limit is not
 *  guessed at. */
export function agentToolNames(
  value: unknown,
  field: string,
  namings: readonly Pick<McpToolNaming, 'tool'>[],
): string[] | undefined {
  if (value === undefined || value === null) return undefined
  const entries = typeof value === 'string' ? splitTools(value) : Array.isArray(value) ? value : undefined
  if (!entries || entries.some((entry) => typeof entry !== 'string'))
    throw new Error(`${field} must be a comma-separated string or a list of tool names`)
  return (entries as string[])
    .map((entry) => entry.replace(/\(.*$/s, '').trim())
    .map((entry) => namings.map((naming) => naming.tool(entry)).find(Boolean) ?? entry)
    .filter(Boolean)
}

/** What an engine that holds whole tools does with each `Tool(pattern)` entry. */
export function agentPatternNotes(meta: Record<string, unknown>): string[] {
  const notes = (value: unknown, verdict: string) =>
    (typeof value === 'string' ? splitTools(value) : Array.isArray(value) ? value : [])
      .filter((entry): entry is string => typeof entry === 'string' && entry.includes('('))
      .map((entry) => `the pattern of ${entry.trim()} (the whole tool is ${verdict})`)
  return [...notes(meta.tools, 'allowed'), ...notes(meta.disallowedTools, 'denied')]
}

/** Commas and spaces separate tools, except inside a specifier. */
function splitTools(value: string): string[] {
  const entries = ['']
  let depth = 0
  for (const char of value) {
    if (char === '(') depth++
    else if (char === ')' && depth) depth--
    if (!depth && /[,\s]/.test(char)) entries.push('')
    else entries[entries.length - 1] += char
  }
  // An unclosed specifier must not swallow the tools after it.
  return (depth ? value.split(/[,\s]+/) : entries).filter(Boolean)
}
