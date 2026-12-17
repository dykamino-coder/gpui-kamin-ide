import { afterEach, expect, it, vi } from 'vitest'
import { grepSearch } from './grep-tool'
import { warmSearch } from '@kamin/bridge-host/main/mcp/tools/warm-search'

vi.mock('@kamin/bridge-host/main/mcp/tools/ripgrep-path', () => ({ ripgrepPath: async () => 'rg' }))
vi.mock('@kamin/bridge-host/main/mcp/tools/local-search/local-grep', () => ({ localGrep: () => null }))

afterEach(() => { vi.restoreAllMocks() })

it.each([
  { scenario: 'without hits', stdout: '', expected: 'ripgrep failed', error: true },
  { scenario: 'with a readable hit', stdout: 'readable.ts:1:hit\n', expected: 'readable.ts:1:hit', error: false },
])('reports a worker read error $scenario', async ({ stdout, expected, error }) => {
  vi.spyOn(warmSearch(), 'run').mockResolvedValueOnce({
    stdout: Buffer.from(stdout), stderr: 'unreadable path', code: 2, truncated: false, timedOut: false,
  })
  const result = await grepSearch({ pattern: 'hit', output_mode: 'content', head_limit: 2 })
  expect(!!result.isError).toBe(error)
  expect(result.content[0]?.text).toContain(expected)
  expect(result.content[0]?.text).toContain('unreadable path')
})

it.each([
  ['complete', 'a:1:hit\nb:1:hit\n', 'a:1:hit\nb:1:hit'],
  ['partial', 'a:1:hit\nb:1:incomplete', 'a:1:hit'],
])('retains complete records on timeout with a %s final line', async (_kind, stdout, kept) => {
  vi.spyOn(warmSearch(), 'run').mockResolvedValueOnce({
    stdout: Buffer.from(stdout), stderr: '', code: 0, truncated: false, timedOut: true,
  })
  const result = await grepSearch({ pattern: 'hit', output_mode: 'content', head_limit: 3 })
  const text = result.content[0]?.text ?? ''
  expect(text.split('\n[')[0]).toBe(kept)
  expect(text).toContain('timed out')
})

it('requests offset plus lookahead and preserves worker order for a newest page', async () => {
  const run = vi.spyOn(warmSearch(), 'run').mockResolvedValueOnce({
    stdout: Buffer.from('skip\0z.ts\0a.ts\0next\0'), newest: 4,
    stderr: '', code: 0, truncated: false, timedOut: false,
  })
  const result = await grepSearch({ pattern: 'hit', head_limit: 2, offset: 1 })
  expect(run.mock.calls[0]?.[1].newest).toBe(4)
  expect(result.content[0]?.text).toBe('Found 2 files\nz.ts\na.ts\n\n[Showing results with pagination = limit: 2, offset: 1]')
})

it('still ranks an old worker response and drops incomplete records from a bounded answer', async () => {
  const base = { stderr: '', code: 0, truncated: false, timedOut: false }
  vi.spyOn(warmSearch(), 'run')
    .mockResolvedValueOnce({ ...base, stdout: Buffer.from('z.ts\na.ts\n') })
    .mockResolvedValueOnce({ ...base, newest: 3, truncated: true, stdout: Buffer.from('z.ts\0partial') })
  const search = () => grepSearch({ pattern: 'hit', head_limit: 2 })
  expect((await search()).content[0]?.text).toBe('Found 2 files\na.ts\nz.ts')
  const text = (await search()).content[0]?.text
  expect(text).toContain('z.ts\n[Output truncated')
  expect(text).not.toContain('partial')
})

it('reports a record limit as pagination', async () => {
  vi.spyOn(warmSearch(), 'run').mockResolvedValueOnce({
    stdout: Buffer.from('a:1:hit\nb:1:hit\nc:1:hit\n'), stderr: '', code: 0, truncated: true, timedOut: false,
  })
  const result = await grepSearch({ pattern: 'hit', output_mode: 'content', head_limit: 2 })
  expect(result.content[0]?.text).toBe('a:1:hit\nb:1:hit\n\n[Showing results with pagination = limit: 2]')
})
