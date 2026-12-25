import { parse } from 'yaml'
import { logger } from './logger'

type Metadata = Record<string, unknown>
const mapping = (value: unknown): value is Metadata => !!value && typeof value === 'object' && !Array.isArray(value)

/** User command hints are free text even when they resemble YAML syntax. */
export function parseUserFrontmatter(text: string, source: string): { meta: Metadata; body: string } {
  if (!/^---\r?\n/.test(text)) return { meta: {}, body: text }
  const closed = (reason: string, body: string) => {
    logger.warn('Incomplete user frontmatter; disabling tools', { source, reason })
    return { meta: { tools: [] }, body }
  }
  const lines = text.match(/[^\n]*(?:\n|$)/g)!
  const fields: { key: string; lines: string[]; value: string }[] = []
  let offset = lines[0]!.length
  let end = -1
  for (const raw of lines.slice(1)) {
    const line = raw.replace(/\r?\n$/, '')
    offset += raw.length
    if (line === '---') {
      end = offset
      break
    }
    const field = /^([\w.-]+):(?:[ \t]*(.*))?$/.exec(line)
    if (field) fields.push({ key: field[1]!, lines: [line], value: field[2] ?? '' })
    else if (/^\s*(?:#.*)?$/.test(line)) fields.at(-1)?.lines.push(line)
    else if ((/^[ \t]/.test(line) || /^-(?:\s|$)/.test(line)) && fields.length) fields.at(-1)!.lines.push(line)
    else return closed('expected key: value', text)
  }
  if (end < 0) return closed('missing closing delimiter', text)
  const header = fields.flatMap((field) => field.lines).join('\n')
  const body = text.slice(end)
  const read = (yaml: string): unknown => parse(yaml, { maxAliasCount: 50 })
  try {
    const meta = read(header)
    if (mapping(meta)) return { meta, body }
    if (meta == null) return { meta: {}, body }
  } catch {
    // Recover individual fields below; do not discard a working component.
  }

  let restrictionLost = false
  const aliases: typeof fields = []
  for (const field of fields) {
    try {
      const parsed = read(field.lines.join('\n'))
      if (!mapping(parsed) || !Object.hasOwn(parsed, field.key)) throw new Error('expected a field')
    } catch (error) {
      // An alias may refer to another field: resolve it in the repaired document.
      if (error instanceof Error && /[Uu]nresolved alias/.test(error.message)) {
        aliases.push(field)
        continue
      }
      restrictionLost ||= /tool|allow|disallow|permission/i.test(field.key)
      field.lines = [`${field.key}: ${JSON.stringify([field.value, ...field.lines.slice(1)].join('\n'))}`]
      logger.warn('Invalid YAML field in user frontmatter; preserving as text', { source, field: field.key })
    }
  }
  const repaired = () => read(fields.flatMap((field) => field.lines).join('\n'))
  let meta: unknown
  try {
    meta = repaired()
  } catch {
    for (const field of aliases) {
      field.lines = [`${field.key}: ${JSON.stringify([field.value, ...field.lines.slice(1)].join('\n'))}`]
      restrictionLost ||= /tool|allow|disallow|permission/i.test(field.key)
      logger.warn('Unresolved user frontmatter alias; preserving as text', { source, field: field.key })
    }
    try {
      meta = repaired()
    } catch {
      return closed('metadata could not be recovered completely', body)
    }
  }
  if (!mapping(meta)) return closed('expected metadata mapping', body)
  if (restrictionLost)
    return { meta: { ...meta, ...closed('tool restriction could not be recovered', body).meta }, body }
  return { meta, body }
}
