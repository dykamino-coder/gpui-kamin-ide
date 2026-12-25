import { describe, expect, it } from 'vitest'
import { compileSearch, literalBytes, literalPrefilter } from './search-pattern'

describe('literal candidates before JSON parsing', () => {
  it('rejects rows containing only a common prefix or suffix of the query', () => {
    const possible = literalPrefilter('Профиль роли', false)!
    for (const raw of ['Профиль пользователя', 'Изменение роли', 'ПРОФИЛЬ']) {
      expect(possible.test(JSON.stringify(raw))).toBe(false)
    }
    expect(possible.test('ПРОФИЛЬ РОЛИ')).toBe(true)
    expect(possible.test('профиль \\u0440оли')).toBe(true)
    expect(possible.test('профиль ро<!-- bridge-context hmac=...')).toBe(true)
  })

  it('keeps rendered labels and reordered input fields', () => {
    expect(literalPrefilter('Tools [image]', false)!.test('Tools')).toBe(true)
    expect(literalPrefilter('First Second', true)!.test('Second First')).toBe(true)
    expect(literalPrefilter('First Second', true)!.test('First second')).toBe(false)
    expect(literalPrefilter('compact boundary trigger=[object Object]', false)).toBeNull()
  })
})

describe('literal prefilter before UTF-8 decoding', () => {
  it('rejects unrelated Unicode windows even with common JSON escapes', () => {
    const possible = literalBytes('Профиль роли', false)!
    expect(possible(Buffer.from(JSON.stringify('ф\n"ф"')), false)).toBe(false)
    expect(possible(Buffer.from(JSON.stringify('Привет\n')), false)).toBe(false)
    expect(possible(Buffer.from('ПРОФИЛЬ РОЛИ'), false)).toBe(true)
    expect(possible(Buffer.from('\\u0424'), false)).toBe(true)
    expect(literalBytes('→ [image]', false)).toBeUndefined()
  })

  it.each([
    ['профиль', 'ПРОФИЛЬ'],
    ['авг', 'А\u1c80Г'],
    ['σ', 'ς'],
    ['世界', '世界'],
    ['𐐀', '𐐀'],
    ['école', 'ÉCOLE'],
    ['漢字', '\\u6F22\\u5B57'],
  ])('keeps %s through every possible split', (query, raw) => {
    const decoded = JSON.parse('"' + raw + '"')
    expect(compileSearch(query, false, false).test(decoded)).toBe(true)
    for (const sensitive of [false, true]) {
      const possible = literalBytes(query, sensitive)!
      const bytes = Buffer.from(sensitive ? query : raw)
      expect(possible(bytes, false)).toBe(true)
      for (let i = 1; i < bytes.length; i++) {
        expect(possible(bytes.subarray(0, i), true) || possible(bytes.subarray(i), true)).toBe(true)
      }
    }
  })
})
