import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { grepSearch } from './grep-tool'
import { walkFallback } from '@kamin/bridge-host/main/mcp/tools/grep-fallback-walk'

vi.mock('@kamin/bridge-host/main/mcp/tools/local-search/local-grep', () => ({ localGrep: () => null }))
vi.mock('@kamin/bridge-host/main/mcp/tools/ripgrep-path', () => ({ ripgrepPath: async () => null }))

const marker = 'TRACKER_NOT_LOADED'
let root: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-projects-'))
  for (let i = 0; i < 24; i++) {
    const folder = path.join(root, 'app-' + i)
    const dep = path.join(folder, 'node_modules', 'lib')
    fs.mkdirSync(dep, { recursive: true })
    fs.writeFileSync(path.join(dep, 'index.js'), marker)
    const file = path.join(folder, 'check.ts')
    fs.writeFileSync(file, marker)
    fs.utimesSync(file, 1000, 1000 + i)
  }
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

const search = async (glob: string, offset = 0) => {
  const res = await grepSearch({ path: root, glob, pattern: marker, head_limit: 20, offset })
  expect(res.isError).toBeFalsy()
  return res.content[0]!.text!.replaceAll('\\', '/')
}

it('prunes dependencies and retains the newest paths across both pages', async () => {
  for (const offset of [0, 20]) {
    const lines = (await search('!**/node_modules/**', offset)).split('\n')
    const count = Math.min(20, 24 - offset)
    expect(lines[0]).toBe('Found ' + count + ' files')
    for (let i = 0; i < count; i++) expect(lines[i + 1]).toMatch('app-' + (23 - offset - i) + '/check.ts')
  }
})

it('reports traversed directories even when nothing matches and never enters excluded packages', async () => {
  const reads = vi.spyOn(fs, 'readdir')
  const progress = vi.fn()
  const answer = await walkFallback(/missing/, root, 'files_with_matches', 21, 5000,
    ['*.ts', '!**/node_modules/**'], true, undefined, null, false, progress)
  expect(answer).toEqual({ results: [], timedOut: false })
  expect(progress).toHaveBeenCalled()
  expect(reads.mock.calls.some(([dir]) => String(dir).includes('node_modules'))).toBe(false)
})

it.each(['**/node_modules/lib/index.js', '!**/node_modules/** **/node_modules/lib/ **/node_modules/lib/index.js'])(
  'allows explicit dependency inclusion with %s', async glob => {
    const text = await search(glob)
    expect(text.split('/node_modules/lib/index.js')).toHaveLength(21)
    expect(text).not.toContain('node_modules and VCS directories are skipped')
  },
)

it('does not descend into an excluded parent for a later file rule alone', async () => {
  for (const glob of ['*.js', '**/node_modules/**/*.js !**/node_modules/**', '!**/node_modules/** **/node_modules/lib/index.js'])
    expect(await search(glob)).toContain('No matches found')
})
