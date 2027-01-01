import { expect, it } from 'vitest'
import { addLatest, keepLatest } from '../keep-latest'

it('drops the oldest entry of a map, and a replaced one is the newest', () => {
  const map = new Map<string, number>()
  for (const [key, value] of [['a', 1], ['b', 2], ['a', 3], ['c', 4]] as const) keepLatest(map, key, value, 2)
  expect([...map]).toEqual([['a', 3], ['c', 4]])
})

it('drops the oldest value of a set, and one seen again is the newest', () => {
  const set = new Set<string>()
  for (const value of ['a', 'b', 'a', 'c']) addLatest(set, value, 2)
  expect([...set]).toEqual(['a', 'c'])
})
