import { afterEach, expect, it, vi } from 'vitest'
import { grepSearch } from './grep-tool'
import { warmSearch } from './warm-search'

vi.mock('./ripgrep-path', () => ({ ripgrepPath: async () => 'rg' }))
vi.mock('./local-search/local-grep', () => ({ localGrep: () => null }))

afterEach(() => { vi.restoreAllMocks() })

it.each([
  { stdout: '', expected: 'ripgrep failed', error: true },
  { stdout: 'readable.ts:1:hit\n', expected: 'readable.ts:1:hit', error: false },
])('reports a worker read error alongside any captured content', async ({ stdout, expected, error }) => {
  vi.spyOn(warmSearch(), 'run').mockResolvedValueOnce({
    stdout: Buffer.from(stdout), stderr: 'unreadable path', code: 2, truncated: false, timedOut: false,
  })
  const result = await grepSearch({ pattern: 'hit', output_mode: 'content', head_limit: 2 })
  expect(!!result.isError).toBe(error)
  expect(result.content[0]?.text).toContain(expected)
  expect(result.content[0]?.text).toContain('unreadable path')
})

it.each([
  ['a:1:hit\nb:1:hit\n', 'a:1:hit\nb:1:hit'],
  ['a:1:hit\nb:1:incomplete', 'a:1:hit'],
])('retains complete records when the worker times out', async (stdout, kept) => {
  vi.spyOn(warmSearch(), 'run').mockResolvedValueOnce({
    stdout: Buffer.from(stdout), stderr: '', code: 0, truncated: false, timedOut: true,
  })
  const result = await grepSearch({ pattern: 'hit', output_mode: 'content', head_limit: 3 })
  const text = result.content[0]?.text ?? ''
  expect(text.split('\n[')[0]).toBe(kept)
  expect(text).toContain('timed out')
})

it('reports a record limit as pagination', async () => {
  vi.spyOn(warmSearch(), 'run').mockResolvedValueOnce({
    stdout: Buffer.from('a:1:hit\nb:1:hit\nc:1:hit\n'), stderr: '', code: 0, truncated: true, timedOut: false,
  })
  const result = await grepSearch({ pattern: 'hit', output_mode: 'content', head_limit: 2 })
  expect(result.content[0]?.text).toBe('a:1:hit\nb:1:hit\n\n[Showing results with pagination = limit: 2]')
})
