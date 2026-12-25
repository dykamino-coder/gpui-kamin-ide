import { afterEach, expect, it, vi } from 'vitest'
import { ReadCache } from './read-cache'

afterEach(() => vi.useRealTimers())

it('reads once and again only after the time or a change', async () => {
  vi.useFakeTimers()
  const cache = new ReadCache<number>(1_000)
  const read = vi.fn(async () => read.mock.calls.length)
  expect([await cache.get('a', read), await cache.get('a', read)]).toEqual([1, 1])
  vi.advanceTimersByTime(1_000)
  expect(await cache.get('a', read)).toBe(2)
  cache.forget('a')
  expect(await cache.get('a', read)).toBe(3)
  cache.set('a', 9)
  expect(await cache.get('a', read)).toBe(9)
})

it.each([
  ['set', (cache: ReadCache<string>) => cache.set('a', 'new')],
  ['forget', (cache: ReadCache<string>) => cache.forget()],
])('does not keep what was read before a %s', async (_name, change) => {
  const cache = new ReadCache<string>()
  let answer!: (value: string) => void
  const early = cache.get('a', () => new Promise((resolve) => (answer = resolve)))
  change(cache)
  answer('old')
  expect(await early).toBe('old')
  expect(await cache.get('a', async () => 'new')).toBe('new')
})

it('does not keep a failed read', async () => {
  const cache = new ReadCache<string>()
  await expect(cache.get('a', () => Promise.reject(new Error('locked')))).rejects.toThrow('locked')
  expect(await cache.get('a', async () => 'read')).toBe('read')
})
