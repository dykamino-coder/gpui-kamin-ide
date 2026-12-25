import { beforeEach, expect, it, vi } from 'vitest'
import { comparisons } from './ripgrep-comparisons.test-support'

const mock = vi.hoisted(() => ({
  run: vi.fn((_rg, _args, _options, done) => done(null, 'ok', '')),
  search: vi.fn(() => ({ stdout: 'ok', code: 0 })),
}))
vi.mock('node:child_process', () => ({ execFile: mock.run }))
vi.mock('@kamin/bridge-host/main/mcp/tools/local-search/local-grep', () => ({ localGrep: mock.search }))

const query = { pattern: 'needle', output_mode: 'count', path: process.cwd() }
beforeEach(() => { vi.clearAllMocks() })

it('shares only identical reference commands and forgets them when the fixture can change', async () => {
  const { checkGrep, verify } = comparisons('rg')
  checkGrep(query, 'default')
  checkGrep({ ...query, '-n': false }, 'no line numbers')
  checkGrep({ ...query, '-i': true }, 'case insensitive')
  await verify()
  expect(mock.search).toHaveBeenCalledTimes(3)
  expect(mock.run).toHaveBeenCalledTimes(2)
  checkGrep(query, 'new tree at the same path')
  await verify()
  expect(mock.run).toHaveBeenCalledTimes(3)
})

it('checks every local answer even when the reference command is shared', async () => {
  const { checkGrep, verify } = comparisons('rg')
  checkGrep(query, 'first')
  mock.search.mockReturnValueOnce({ stdout: 'different', code: 0 })
  checkGrep(query, 'second')
  await expect(verify()).rejects.toMatchObject({ actual: { label: 'second', stdout: 'different' } })
  expect(mock.run).toHaveBeenCalledTimes(1)
})
