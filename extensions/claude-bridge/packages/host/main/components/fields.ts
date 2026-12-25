// The front matter of a skill, command or agent, read by field. A field can have
// two spellings: the first one present counts.
import {
  decodeYamlScalar,
  extractFrontmatter,
  matchYamlField,
  parseYamlBool,
  parseYamlInt,
  parseYamlList,
} from '../plugin-helpers'

export function frontmatterFields(content: string) {
  const block = extractFrontmatter(content) ?? ''
  const raw = (...keys: string[]): string | undefined => {
    for (const key of keys) {
      const value = matchYamlField(block, key)
      if (value !== undefined) return value
    }
    return undefined
  }
  const parsed =
    <T>(parse: (value: string) => T | null) =>
    (...keys: string[]): T | undefined => {
      const value = raw(...keys)
      return value ? (parse(value) ?? undefined) : undefined
    }
  return {
    raw,
    text: parsed(decodeYamlScalar),
    flag: parsed(parseYamlBool),
    count: parsed(parseYamlInt),
    list: parsed(parseYamlList),
  }
}

/** The row without the fields that have no value: they do not cross to a page. */
export function present<T extends object>(row: T): T {
  for (const key in row) if (row[key] === undefined) delete row[key]
  return row
}
