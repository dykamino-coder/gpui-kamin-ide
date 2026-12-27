import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import { grepSearch } from '../grep-tool'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { localGrep, type LocalGrepOptions } from './local-grep'

let dir: string
beforeEach(() => {
  vi.stubEnv('RIPGREP_CONFIG_PATH', '')
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-grep-page-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  fs.rmSync(dir, { recursive: true, force: true })
})

function request(searchPath: string, options?: Partial<LocalGrepOptions>): LocalGrepOptions {
  return {
    pattern: 'é', searchPath, outputMode: 'content', globs: [], vcsDirectories: [],
    caseInsensitive: false, showLineNumbers: true, multiline: false, maxColumns: 3,
    contentLimit: 2, ...options,
  }
}

const budget = () => ({ bytes: 1000, entries: 100, deadline: Infinity })

function search(searchPath: string, options?: Partial<LocalGrepOptions>) {
  return localGrep(request(searchPath, options), budget())
}

it('counts UTF-8 bytes including terminators and preserves the last unterminated line', () => {
  const file = path.join(dir, 'one.txt')
  fs.writeFileSync(file, '\né\r\né\né')
  const page = '2:[Omitted long matching line]\n3:é\n'
  expect(search(file)?.stdout).toBe(page)
  expect(search(file, { contentLimit: 0 })?.stdout).toBe(page + '4:é\n')
  expect(search(file, { outputMode: 'count' })?.stdout).toBe('3\n')
})

it('stops opening files across nested directories once the lookahead is full', () => {
  for (const name of ['a', 'b', 'c']) {
    const sub = path.join(dir, name)
    fs.mkdirSync(sub)
    fs.writeFileSync(path.join(sub, 'one.txt'), 'é\né\né')
  }
  const open = vi.spyOn(fs, 'openSync')
  const result = search(dir)
  expect(result?.stdout.match(/:é\n/g)).toHaveLength(2)
  expect(open.mock.calls.filter(([file]) => String(file).endsWith('one.txt'))).toHaveLength(1)
})

it('limits count by matching files, but counts each retained file in full', () => {
  for (const name of ['a', 'b', 'c', 'd']) fs.writeFileSync(path.join(dir, name), 'é\né\né')
  const open = vi.spyOn(fs, 'openSync')
  const counts = search(dir, { outputMode: 'count' })
  expect(counts?.stdout.match(/:3\n/g)).toHaveLength(2)
  expect(open.mock.calls.filter(([file]) => path.dirname(String(file)) === dir)).toHaveLength(2)
  expect(search(dir, { outputMode: 'files_with_matches' })?.stdout.trim().split('\n')).toHaveLength(4)
})

it('returns the requested page and lookahead without re-statting matches', async () => {
  const files = ['a', 'b', 'c'].map(name => path.join(dir, name))
  for (const [i, file] of files.entries()) {
    fs.writeFileSync(file, 'marker')
    fs.utimesSync(file, 1000, 1000 + i)
  }
  vi.spyOn(performance, 'now').mockReturnValue(1)
  const sync = vi.spyOn(fs, 'statSync')
  const callbackStat = vi.spyOn(fs, 'stat')
  const asyncStat = vi.spyOn(fsp, 'stat')
  const input = { pattern: 'marker', path: dir, relative_paths: true }
  const page = await grepSearch({ ...input, offset: 1, head_limit: 1 }, { cwd: dir })
  expect(page.content[0]?.text).toBe('Found 1 file\nb\n\n[Showing results with pagination = limit: 1, offset: 1]')
  const all = await grepSearch(input, { cwd: dir })
  expect(all.content[0]?.text).toBe('Found 3 files\nc\nb\na')
  for (const [file] of [...sync.mock.calls, ...callbackStat.mock.calls, ...asyncStat.mock.calls]) {
    expect(files).not.toContain(file)
  }
})

it.each(['é', '^é$'])('ranks %s with metadata from the read handle and excludes denied paths first', async pattern => {
  const files = ['a', 'b', 'c', 'd', 'private'].map(name => path.join(dir, name))
  for (const [i, file] of files.entries()) {
    fs.writeFileSync(file, 'é\n')
    fs.utimesSync(file, 1000, 1000 + i)
  }
  const open = vi.spyOn(fs, 'openSync')
  const options = request(dir, { pattern, outputMode: 'files_with_matches', fileWindow: 2 })
  const result = await localGrep(options, budget(), async file => file === files[4])
  expect(result).toEqual({ code: 0, stdout: '', ranked: [files[3], files[2]] })
  expect(open.mock.calls.some(([file]) => file === files[4])).toBe(false)
})

it('defers a binary file to ripgrep even for a literal match before the NUL', () => {
  const file = path.join(dir, 'binary')
  fs.writeFileSync(file, 'é\n\0')
  expect(search(file, { outputMode: 'files_with_matches' })).toBeNull()
})

it('leaves a line that would hold the search for seconds to ripgrep', () => {
  const file = path.join(dir, 'packed.js')
  fs.writeFileSync(file, 'short c\n' + 'ab'.repeat(3000) + '\nabc')
  const wide = { bytes: 100_000, entries: 100, deadline: Infinity }
  const run = (pattern: string, caseInsensitive = false) => localGrep({
    pattern, searchPath: file, outputMode: 'content', globs: [], vcsDirectories: [],
    caseInsensitive, showLineNumbers: true, multiline: false, maxColumns: 500,
  }, wide)
  expect(run('a.*b.*c')).toBeNull()
  expect(run('a{2,}.*c')).toBeNull()
  // One open repetition and a plain word stay cheap on this length.
  expect(run('b.*c')?.stdout).toBe('3:abc\n')
  expect(run('[.*+]\\*C', true)?.stdout).toBe('')
  expect(run('SHORT', true)?.stdout).toBe('1:short c\n')
})
