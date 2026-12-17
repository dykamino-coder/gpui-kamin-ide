import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readFile, writeFile, editFile, globSearch, grepSearch } from './file-system'
import { warmSearch } from '@kamin/bridge-host/main/mcp/tools/warm-search'

vi.mock('@kamin/bridge-host/main/mcp/tools/ripgrep-path', () => ({ ripgrepPath: async () => 'rg' }))
vi.mock('@kamin/bridge-host/main/mcp/tools/local-search/local-grep', () => ({ localGrep: () => null }))

let dir: string
let file: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-params-'))
  file = path.join(dir, 'doc.txt')
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(dir, { recursive: true, force: true })
})

it('bounds a later Grep content page by offset, limit and one lookahead row', async () => {
  const run = vi.spyOn(warmSearch(), 'run').mockResolvedValueOnce({
    stdout: Buffer.from('a:1:hit\nb:1:hit\nc:1:hit\nd:1:hit\n'), stderr: '', code: 0, truncated: true, timedOut: false,
  })
  const result = await grepSearch({ path: dir, pattern: 'hit', output_mode: 'content', head_limit: 1, offset: 2 })
  expect(run.mock.calls[0]?.[1].maxRecords).toBe(4)
  expect(result.content[0]?.text).toBe('c:1:hit\n\n[Showing results with pagination = limit: 1, offset: 2]')
})

it('rejects invalid search parameters before walking the tree', async () => {
  expect((await globSearch({ pattern: 123, path: dir })).content[0]?.text).toMatch(/pattern.*string/)
  for (const search of [globSearch, grepSearch]) {
    expect((await search({ pattern: 'x', path: 1 })).content[0]?.text).toMatch(/path.*string/)
  }
})

it.each([{ limit: -1 }, { limit: 0 }, { offset: -1 }, { limit: 0.5 }, { offset: NaN }, { limit: '1' }])(
  'rejects an invalid Read range %j rather than exposing the default page', async range => {
    await fs.writeFile(file, 'first\nsecond')
    const result = await readFile({ file_path: file, ...range })
    expect(result.isError).toBe(true)
    expect(result.content[0]?.text).toMatch(/offset|limit/)
  },
)

it.each(['head_limit', 'offset', '-A', '-B', '-C', 'context'])('checks Grep %s before searching', async key => {
  const run = vi.spyOn(warmSearch(), 'run')
  for (const value of [-1, 1.5, '1', NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    const result = await grepSearch({ path: dir, pattern: 'hit', [key]: value })
    expect(result.isError).toBe(true)
    expect(result.content[0]?.text).toContain(key)
  }
  expect(run).not.toHaveBeenCalled()
})

it('does not replace a lone surrogate during Write or truncate the original', async () => {
  await fs.writeFile(file, 'original')
  expect((await writeFile({ file_path: file, content: 'bad\udfff' })).isError).toBe(true)
  expect(await fs.readFile(file, 'utf8')).toBe('original')
})

it('checks Edit Unicode before creating a missing file but accepts real pairs', async () => {
  const create = (new_string: string) => editFile({ file_path: file, old_string: '', new_string })
  expect((await create('bad\ud800')).isError).toBe(true)
  expect(await fs.readdir(dir)).toEqual([])
  expect((await create('😀')).isError).toBeFalsy()
  expect(await fs.readFile(file, 'utf8')).toBe('😀')
})

it('rejects malformed paths before replacement character encoding can select another file', async () => {
  const victim = path.join(dir, 'bad\ufffd')
  const file_path = path.join(dir, 'bad\ud800')
  await fs.writeFile(victim, 'original')
  for (const result of [
    await readFile({ file_path }),
    await editFile({ file_path, old_string: 'original', new_string: 'edited' }),
    await writeFile({ file_path, content: 'written' }),
  ]) expect(result.content[0]?.text).toMatch(/file_path.*Unicode/)
  expect(await fs.readFile(victim, 'utf8')).toBe('original')
})
