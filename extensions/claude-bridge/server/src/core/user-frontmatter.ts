import { parse } from 'yaml'
import { logger } from './logger'

type Metadata = Record<string, unknown>
const mapping = (value: unknown): value is Metadata => !!value && typeof value === 'object' && !Array.isArray(value)

/** User command hints are free text even when they resemble YAML syntax. */
export function parseUserFrontmatter(text: string, source: string): { meta: Metadata; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)
  if (!match) return { meta: {}, body: text }
  const header = match[1]!
  const body = text.slice(match[0].length)
  const read = (yaml: string): unknown => parse(yaml, { maxAliasCount: 50 })
  try {
    const meta = read(header)
    if (mapping(meta)) return { meta, body }
    if (meta == null) return { meta: {}, body }
  } catch {
    // Recover individual fields below; do not discard a working component.
  }

  const fields: { key: string; lines: string[]; value: string }[] = []
  for (const line of header.split(/\r?\n/)) {
    const field = /^([\w.-]+):(?:[ \t]*(.*))?$/.exec(line)
    if (field) fields.push({ key: field[1]!, lines: [line], value: field[2] ?? '' })
    else if (/^\s*(?:#.*)?$/.test(line)) fields.at(-1)?.lines.push(line)
    else if (/^[ \t]/.test(line) && fields.length) fields.at(-1)!.lines.push(line)
    else {
      logger.warn('Unparseable user frontmatter; using empty metadata', { source, reason: 'expected key: value' })
      return { meta: {}, body }
    }
  }
  const meta: Metadata = {}
  for (const field of fields) {
    let value: unknown
    try {
      const parsed = read(field.lines.join('\n'))
      if (!mapping(parsed) || !Object.hasOwn(parsed, field.key)) throw new Error('expected a field')
      value = parsed[field.key]
    } catch {
      value = [field.value, ...field.lines.slice(1)].join('\n')
      logger.warn('Invalid YAML field in user frontmatter; preserving as text', { source, field: field.key })
    }
    Object.defineProperty(meta, field.key, { value, enumerable: true, configurable: true, writable: true })
  }
  return { meta, body }
}
