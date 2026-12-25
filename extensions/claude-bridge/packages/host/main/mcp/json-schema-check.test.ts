import { describe, expect, it } from 'vitest'
import { schemaMismatch } from './json-schema-check'

describe('JSON Schema check of tool output', () => {
  const schema = {
    type: 'object',
    required: ['items', 'total'],
    additionalProperties: false,
    properties: {
      total: { type: 'integer', minimum: 0 },
      items: { type: 'array', items: { $ref: '#/$defs/item' }, maxItems: 3 },
      note: { type: ['string', 'null'], maxLength: 4 },
      kind: { enum: ['a', 'b'] },
      either: { oneOf: [{ type: 'string' }, { type: 'number' }] },
    },
    $defs: { item: { type: 'object', required: ['id'], properties: { id: { type: 'string', pattern: '^[a-z]+$' } } } },
  }

  it('accepts a conforming value', () => {
    expect(schemaMismatch(schema, { total: 1, items: [{ id: 'abc' }], note: null, kind: 'a', either: 2 })).toBeUndefined()
  })

  it.each([
    [{ items: [] }, '/: missing required property "total"'],
    [{ total: 1.5, items: [] }, '/total: expected integer, got number'],
    [{ total: -1, items: [] }, '/total: below the minimum 0'],
    [{ total: 0, items: [{ id: 'ABC' }] }, '/items/0/id: does not match ^[a-z]+$'],
    [{ total: 0, items: [{}] }, '/items/0: missing required property "id"'],
    [{ total: 0, items: [], extra: 1 }, '/: property "extra" is not allowed'],
    [{ total: 0, items: [], note: 'longer' }, '/note: longer than 4'],
    [{ total: 0, items: [], kind: 'c' }, '/kind: not one of the allowed values'],
    [{ total: 0, items: [], either: true }, '/either: does not match exactly one of oneOf'],
    [{ total: 0, items: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }] }, '/items: more than 3 items'],
  ])('names where %j breaks the schema', (value, reason) => {
    expect(schemaMismatch(schema, value)).toBe(reason)
  })

  it('treats format as an annotation and an outside $ref as unknown', () => {
    expect(schemaMismatch({ type: 'string', format: 'email' }, 'not an email')).toBeUndefined()
    expect(schemaMismatch({ $ref: 'https://example.invalid/schema' }, 1)).toBeUndefined()
  })

  it('applies if/then/else, allOf, not and contains', () => {
    const conditional = { if: { properties: { kind: { const: 'n' } } }, then: { required: ['n'] }, else: { required: ['s'] } }
    expect(schemaMismatch(conditional, { kind: 'n' })).toBe('/: missing required property "n"')
    expect(schemaMismatch(conditional, { kind: 'x', s: 1 })).toBeUndefined()
    expect(schemaMismatch({ allOf: [{ type: 'number' }, { maximum: 3 }] }, 4)).toBe('/: above the maximum 3')
    expect(schemaMismatch({ not: { type: 'null' } }, null)).toBe('/: matches a schema it must not')
    expect(schemaMismatch({ contains: { const: 2 } }, [1, 3])).toBe('/: fewer than 1 matching items')
  })
})