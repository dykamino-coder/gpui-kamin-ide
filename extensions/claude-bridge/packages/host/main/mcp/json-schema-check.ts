// Checks a value against a JSON Schema: the applicator and validation
// vocabularies of draft 2020-12 (with draft-07 `items` arrays and
// `definitions`). `format` and content keywords are annotations, as the default
// dialect says; a `$ref` outside the schema is not followed.
// https://json-schema.org/draft/2020-12/json-schema-validation
import { isRecord } from '@kamin/bridge-contracts/is-record'
type Node = Record<string, any>

const MAX_DEPTH = 64

function object(value: unknown): value is Node {
  return isRecord(value)
}

function typeOf(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

function hasType(type: unknown, value: unknown): boolean {
  switch (type) {
    case 'integer': return Number.isInteger(value)
    case 'number': return typeof value === 'number' && Number.isFinite(value)
    case 'object': return object(value)
    default: return typeOf(value) === type
  }
}

function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, i) => equal(item, b[i]))
  if (object(a) && object(b)) {
    const keys = Object.keys(a)
    return keys.length === Object.keys(b).length && keys.every((key) => key in b && equal(a[key], b[key]))
  }
  return false
}

function pointer(root: unknown, ref: string): unknown {
  if (!ref.startsWith('#')) return undefined
  const parts = ref.slice(1).split('/').slice(1).map((part) => decodeURIComponent(part).replace(/~1/g, '/').replace(/~0/g, '~'))
  return parts.reduce<unknown>((node, part) => (object(node) || Array.isArray(node) ? (node as Node)[part] : undefined), root)
}

function matches(pattern: unknown, text: string): boolean {
  if (typeof pattern !== 'string') return true
  try { return new RegExp(pattern, 'u').test(text) } catch { return true }
}

/** The first place `value` breaks `schema`, as "<json pointer>: <reason>", or undefined. */
export function schemaMismatch(schema: unknown, value: unknown): string | undefined {
  return check(schema, value, '', schema, 0)
}

function check(schema: unknown, value: unknown, path: string, root: unknown, depth: number): string | undefined {
  if (schema === false) return `${path || '/'}: no value is allowed here`
  if (!object(schema) || depth > MAX_DEPTH) return undefined
  const at = path || '/'
  const s = schema
  const nested = (next: unknown, item: unknown, where = path) => check(next, item, where, root, depth + 1)
  if (typeof s.$ref === 'string') {
    const failed = nested(pointer(root, s.$ref), value)
    if (failed) return failed
  }
  if (s.type !== undefined) {
    const types: unknown[] = Array.isArray(s.type) ? s.type : [s.type]
    if (!types.some((type) => hasType(type, value))) return `${at}: expected ${types.join(' or ')}, got ${typeOf(value)}`
  }
  if ('const' in s && !equal(s.const, value)) return `${at}: expected ${JSON.stringify(s.const)}`
  if (Array.isArray(s.enum) && !s.enum.some((option: unknown) => equal(option, value))) return `${at}: not one of the allowed values`
  if (typeof value === 'number') {
    if (typeof s.minimum === 'number' && value < s.minimum) return `${at}: below the minimum ${s.minimum}`
    if (typeof s.maximum === 'number' && value > s.maximum) return `${at}: above the maximum ${s.maximum}`
    if (typeof s.exclusiveMinimum === 'number' && value <= s.exclusiveMinimum) return `${at}: not above ${s.exclusiveMinimum}`
    if (typeof s.exclusiveMaximum === 'number' && value >= s.exclusiveMaximum) return `${at}: not below ${s.exclusiveMaximum}`
    if (typeof s.multipleOf === 'number' && s.multipleOf > 0 && !Number.isInteger(value / s.multipleOf)) return `${at}: not a multiple of ${s.multipleOf}`
  }
  if (typeof value === 'string') {
    const length = [...value].length
    if (typeof s.minLength === 'number' && length < s.minLength) return `${at}: shorter than ${s.minLength}`
    if (typeof s.maxLength === 'number' && length > s.maxLength) return `${at}: longer than ${s.maxLength}`
    if (!matches(s.pattern, value)) return `${at}: does not match ${s.pattern}`
  }
  if (Array.isArray(value)) {
    if (typeof s.minItems === 'number' && value.length < s.minItems) return `${at}: fewer than ${s.minItems} items`
    if (typeof s.maxItems === 'number' && value.length > s.maxItems) return `${at}: more than ${s.maxItems} items`
    if (s.uniqueItems === true && value.some((item, i) => value.findIndex((other) => equal(other, item)) !== i)) return `${at}: items are not unique`
    const prefix: unknown[] = Array.isArray(s.prefixItems) ? s.prefixItems : Array.isArray(s.items) ? s.items : []
    const rest = Array.isArray(s.items) ? s.additionalItems : s.items
    for (let i = 0; i < value.length; i++) {
      const failed = nested(i < prefix.length ? prefix[i] : rest, value[i], `${path}/${i}`)
      if (failed) return failed
    }
    if (s.contains !== undefined) {
      const count = value.filter((item) => !nested(s.contains, item)).length
      const least = typeof s.minContains === 'number' ? s.minContains : 1
      if (count < least) return `${at}: fewer than ${least} matching items`
      if (typeof s.maxContains === 'number' && count > s.maxContains) return `${at}: more than ${s.maxContains} matching items`
    }
  }
  if (object(value)) {
    const keys = Object.keys(value)
    for (const key of Array.isArray(s.required) ? s.required : []) {
      if (!(key in value)) return `${at}: missing required property "${key}"`
    }
    if (typeof s.minProperties === 'number' && keys.length < s.minProperties) return `${at}: fewer than ${s.minProperties} properties`
    if (typeof s.maxProperties === 'number' && keys.length > s.maxProperties) return `${at}: more than ${s.maxProperties} properties`
    const properties: Node = object(s.properties) ? s.properties : {}
    const patterns: Node = object(s.patternProperties) ? s.patternProperties : {}
    for (const key of keys) {
      const where = `${path}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`
      if (s.propertyNames !== undefined) {
        const failed = nested(s.propertyNames, key, where)
        if (failed) return failed
      }
      let known = key in properties
      if (known) {
        const failed = nested(properties[key], value[key], where)
        if (failed) return failed
      }
      for (const [pattern, next] of Object.entries(patterns)) {
        if (!matches(pattern, key)) continue
        known = true
        const failed = nested(next, value[key], where)
        if (failed) return failed
      }
      if (!known && s.additionalProperties !== undefined) {
        if (s.additionalProperties === false) return `${at}: property "${key}" is not allowed`
        const failed = nested(s.additionalProperties, value[key], where)
        if (failed) return failed
      }
    }
    for (const [key, needed] of Object.entries(object(s.dependentRequired) ? s.dependentRequired : {})) {
      const missing = key in value && Array.isArray(needed) ? needed.find((other) => !(other in value)) : undefined
      if (missing !== undefined) return `${at}: "${key}" requires "${missing}"`
    }
  }
  for (const part of Array.isArray(s.allOf) ? s.allOf : []) {
    const failed = nested(part, value)
    if (failed) return failed
  }
  if (Array.isArray(s.anyOf) && !s.anyOf.some((part: unknown) => !nested(part, value))) return `${at}: matches none of anyOf`
  if (Array.isArray(s.oneOf) && s.oneOf.filter((part: unknown) => !nested(part, value)).length !== 1) return `${at}: does not match exactly one of oneOf`
  if (s.not !== undefined && !nested(s.not, value)) return `${at}: matches a schema it must not`
  if (s.if !== undefined) {
    const branch = nested(s.if, value) ? s.else : s.then
    const failed = branch === undefined ? undefined : nested(branch, value)
    if (failed) return failed
  }
  return undefined
}