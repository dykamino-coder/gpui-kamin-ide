// The front matter of a skill, command, agent or style, read as the Claude CLI
// reads it.
import YAML from 'yaml'

/** The text between the `---` marks, or null without them. */
export function extractFrontmatter(content: string): string | null {
  return content.match(/^\uFEFF?---\s*\n([\s\S]*?)\n---/)?.[1] ?? null
}

/** The first line of the text below the front matter, as a description. */
export function firstBodyLine(content: string, fallback = ''): string {
  const body = content.replace(/^\uFEFF?---[\s\S]*?---\s*/, '').trim()
  const first = body.split('\n')[0]?.replace(/^#+\s*/, '').trim() || fallback
  return first.length > 100 ? first.slice(0, 97) + '...' : first
}

/** Every field by name; none for a block that is no map. */
export function parseFrontmatter(block: string): Record<string, unknown> {
  try {
    const parsed: unknown = YAML.parse(block)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return parseEachField(block)
  }
}

/** One bad field (`description: Use when: asked`) does not take the others
 *  along: each is read on its own, and the bad one is the text as written. */
function parseEachField(block: string): Record<string, unknown> {
  const fields: Record<string, unknown> = {}
  for (const chunk of block.split(/^(?=[\w-]+:(?:\s|$))/m)) {
    const [, key, text = ''] = /^([\w-]+):\s*([\s\S]*)$/.exec(chunk) ?? []
    if (!key) continue
    try {
      fields[key] = (YAML.parse(chunk) as Record<string, unknown>)[key]
    } catch {
      fields[key] = text.replace(/\s+/g, ' ').trim()
    }
  }
  return fields
}

function textOf(value: unknown): string {
  if (Array.isArray(value)) return value.map(textOf).filter(Boolean).join(', ')
  return value !== null && typeof value === 'object' ? JSON.stringify(value) : String(value)
}

const WORDS: Record<string, boolean> = {
  true: true, yes: true, y: true, on: true, '1': true,
  false: false, no: false, n: false, off: false, '0': false,
}

/** A yes or no in any of its spellings; undefined for another value. */
export function flagOf(value: unknown): boolean | undefined {
  return WORDS[String(value).trim().toLowerCase()]
}

function countOf(value: unknown): number | undefined {
  const count = typeof value === 'string' && value.trim() ? Number(value) : value
  return typeof count === 'number' && Number.isInteger(count) && count > 0 ? count : undefined
}

/** A list, or its items in one line. A tool's rule in brackets is one item: `Bash(git add *), Read`. */
function listOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => (item === null ? '' : textOf(item).trim())).filter(Boolean)
  return textOf(value).match(/(?:\([^)]*\)|[^,\s(]|\()+/g) ?? []
}

/** The fields by what they hold. A field can have two spellings: the first one present counts. */
export function frontmatterFields(content: string) {
  const fields = parseFrontmatter(extractFrontmatter(content) ?? '')
  const read =
    <T>(as: (value: unknown) => T | undefined) =>
    (...names: string[]): T | undefined => {
      const name = names.find((candidate) => fields[candidate] !== undefined && fields[candidate] !== null)
      const value = name === undefined ? undefined : fields[name]
      return value === undefined || value === '' ? undefined : as(value)
    }
  return { text: read(textOf), flag: read(flagOf), count: read(countOf), list: read(listOf) }
}
