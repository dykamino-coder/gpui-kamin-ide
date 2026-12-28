import { expect, it, vi } from 'vitest'
import { grepPage } from './grep-records'

it.each(['files_with_matches', 'content', 'count'] as const)('can cancel %s while every result is denied', async outputMode => {
  const controller = new AbortController()
  const reason = new Error('stop filtering')
  let inspected = 0
  const deniedLine = () => {
    if (++inspected === 1) setImmediate(() => controller.abort(reason))
    return true
  }
  const stdout = 'private-file:1:hit\n'.repeat(32768)
  await expect(grepPage(stdout, false, { outputMode, offset: 0, headLimit: 20, deniedLine, deniedPath: deniedLine }, controller.signal))
    .rejects.toBe(reason)
  expect(inspected).toBeLessThan(32768)
})

const options = { outputMode: 'count', headLimit: 1, offset: 1 } as const

it('applies read rules before offset and stops after one visible lookahead', async () => {
  const deniedLine = vi.fn((line: string) => line.startsWith('private'))
  const stdout = 'private:10\r\na:2\r\nprivate:3\r\nя:5\r\nc:7\r\nd:8\r\n'
  expect(await grepPage(stdout, false, { ...options, deniedLine })).toEqual({ page: ['я:5'], available: 3 })
  expect(deniedLine).toHaveBeenCalledTimes(5)
})

it.each([true, false])('handles a partial final record with partial=%s', async partial => {
  const stdout = 'a:2\r\nb:3\nc:4'
  const result = await grepPage(stdout, partial, { ...options, headLimit: 0 })
  expect(result.page).toEqual(partial ? ['b:3'] : ['b:3', 'c:4'])
  expect(result.available).toBe(partial ? 2 : 3)
})

it('keeps a complete record ending at a byte boundary and an empty content row', async () => {
  const result = await grepPage('a\r\n\nlast\n', true, { ...options, outputMode: 'content', headLimit: 0 })
  expect(result.page).toEqual(['', 'last'])
})

it('filters before ranking and includes the last complete path', async () => {
  const result = await grepPage('missing-z\nmissing-b\nmissing-a\nmissing-c\nmissing', true, {
    ...options, outputMode: 'files_with_matches', deniedPath: line => line === 'missing-b',
  })
  expect(result).toEqual({ page: ['missing-c'], available: 3 })
})
