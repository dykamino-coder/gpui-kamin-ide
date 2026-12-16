// Deduplicating a batch against the replay cache costs the batch, not the
// cache: the key set is kept between batches and rebuilt only when the cache
// changed outside it (trimmed, replaced).
import { expect, it } from 'vitest'
import { EntryKeyIndex } from '../session/entry-key-index.js'

const row = (pos: number) => ({ uuid: `u${pos}`, _pos: pos })

it('appends only records the cache does not hold, by position then uuid', () => {
  const index = new EntryKeyIndex()
  const cache: { uuid?: string; _pos?: number }[] = []
  index.appendNew(cache, [row(0), row(1)])
  index.appendNew(cache, [row(1), row(2), { uuid: 'live' }, { uuid: 'live' }, {}])
  expect(cache.map(r => r.uuid ?? '-')).toEqual(['u0', 'u1', 'u2', 'live', '-'])
})

it('keeps its key set between batches and re-reads the cache only after an outside change', () => {
  const index = new EntryKeyIndex()
  const cache: { uuid?: string; _pos?: number }[] = []
  for (let i = 0; i < 10; i++) index.appendNew(cache, [row(i)])
  expect(index.rebuilds).toBe(1)
  cache.splice(0, 5) // a trim drops the oldest rows
  index.appendNew(cache, [row(0), row(10)])
  expect(index.rebuilds).toBe(2)
  expect(cache.map(r => r._pos)).toEqual([5, 6, 7, 8, 9, 0, 10])
  const replaced = [row(3)]
  index.appendNew(replaced, [row(3), row(4)])
  expect(replaced.map(r => r._pos)).toEqual([3, 4])
  expect(index.rebuilds).toBe(3)
})

it('rotates a bounded cache without reindexing or remembering evicted keys', () => {
  const index = new EntryKeyIndex()
  const cache: ReturnType<typeof row>[] = []
  for (let i = 0; i < 1000; i++) index.appendNew(cache, [row(i), row(i)], 100)
  expect(index.rebuilds).toBe(1)
  expect(cache).toEqual(Array.from({ length: 100 }, (_, i) => row(900 + i)))
  index.appendNew(cache, [row(999), row(0)], 100)
  expect(cache.slice(-2)).toEqual([row(999), row(0)])
})
