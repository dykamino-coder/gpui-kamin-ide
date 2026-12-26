// The form an elicitation's requestedSchema describes, and the answer built
// from it. Primitive fields as MCP 2025-06-18 defines them, plus the enum forms
// of 2025-11-25: titled single-select (`oneOf` of `const`/`title`, or the
// legacy `enumNames`) and multi-select (`type: array` with `items.enum` or
// `items.anyOf`), answered as an array. A field's `default` is its starting value.
// https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation#supported-schema-types
type Field = Record<string, any> | undefined

export interface SchemaOption { value: string; label: string }
export interface SchemaField {
  label: string
  type: 'text' | 'enum' | 'boolean' | 'multi'
  options?: SchemaOption[]
}

function titled(list: unknown): SchemaOption[] | undefined {
  if (!Array.isArray(list)) return undefined
  const options = list
    .filter((item) => item && typeof item === 'object' && 'const' in item)
    .map((item) => ({ value: String(item.const), label: typeof item.title === 'string' ? item.title : String(item.const) }))
  return options.length ? options : undefined
}

function plain(values: unknown, names?: unknown): SchemaOption[] | undefined {
  if (!Array.isArray(values)) return undefined
  return values.map((value, i) => ({
    value: String(value),
    label: Array.isArray(names) && typeof names[i] === 'string' ? names[i] : String(value),
  }))
}

/** How one property is asked. */
export function schemaField(key: string, field: Field): SchemaField {
  const label = field?.title || field?.description || key
  if (field?.type === 'array') {
    const options = plain(field.items?.enum) ?? titled(field.items?.anyOf) ?? titled(field.items?.oneOf)
    if (options) return { label, type: 'multi', options }
  }
  const single = titled(field?.oneOf) ?? titled(field?.anyOf) ?? plain(field?.enum, field?.enumNames)
  if (single) return { label, type: 'enum', options: single }
  if (field?.type === 'boolean') return { label, type: 'boolean' }
  return { label, type: 'text' }
}

/** A field's starting value in the form's string encoding: its schema default, or empty. */
export function schemaDefault(field: Field): string {
  const value = field?.default
  if (field?.type === 'array') return Array.isArray(value) ? JSON.stringify(value.map(String)) : ''
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

/** A multi-select's value is kept as a JSON array of the chosen values. */
export function multiValues(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.map(String) : []
  } catch {
    return []
  }
}

export function schemaAnswer(properties: Record<string, Field> | undefined,
  values: Record<string, string>): Record<string, unknown> {
  const answer: Record<string, unknown> = Object.create(null)
  for (const [key, field] of Object.entries(properties ?? {})) {
    const raw = values[key] ?? schemaDefault(field)
    if (field?.type === 'array') {
      if (raw) answer[key] = multiValues(raw)
    } else if (field?.type === 'boolean') {
      if (raw === 'true' || raw === 'false') answer[key] = raw === 'true'
    } else if (field?.type === 'integer' || field?.type === 'number') {
      if (!raw.trim()) continue
      const number = Number(raw)
      const valid = field.type === 'integer' ? Number.isSafeInteger(number) : Number.isFinite(number)
      answer[key] = valid ? number : raw
    } else if (raw || !(field?.enum || field?.oneOf || field?.anyOf)) {
      // An unchosen select is left out: an empty string is not one of its values.
      answer[key] = raw
    }
  }
  return answer
}

/** The fields that a question asks for. */
export function schemaProperties(schema: unknown): Record<string, any> | undefined {
  return schema && typeof schema === 'object' ? (schema as { properties?: Record<string, any> }).properties : undefined
}
