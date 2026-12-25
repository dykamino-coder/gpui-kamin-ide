import { expect, it } from 'vitest'
import { BoundedMap } from './bounded-map'

it('evicts the least recently read or replaced entry without timers', () => {
  const cache = new BoundedMap<string, number | undefined>(2)
  cache.set('a', undefined).set('b', 2)
  expect(cache.get('a')).toBeUndefined()
  cache.set('c', 3)
  expect(cache.has('a')).toBe(true)
  expect(cache.has('b')).toBe(false)
  cache.set('a', 4).set('d', 5)
  expect([...cache]).toEqual([
    ['a', 4],
    ['d', 5],
  ])
  expect(cache.get('absent')).toBeUndefined()
  expect(cache.size).toBe(2)
  cache.clear()
  expect(cache.size).toBe(0)
})

it.each([0, -1, 1.5, Infinity, NaN])('rejects invalid capacity %s', (capacity) => {
  expect(() => new BoundedMap(capacity)).toThrow(RangeError)
})
