import { expect, it } from 'vitest'
import { isRecord, recordOf } from '../is-record'

it('takes an object with fields, never null, an array or a plain value', () => {
  const row = { a: 1 }
  expect(isRecord(row)).toBe(true)
  expect(recordOf(row)).toBe(row)
  for (const other of [null, undefined, [], [row], '', 'text', 0, 7, true, () => row]) {
    expect(isRecord(other)).toBe(false)
    expect(recordOf(other)).toBeUndefined()
  }
})
