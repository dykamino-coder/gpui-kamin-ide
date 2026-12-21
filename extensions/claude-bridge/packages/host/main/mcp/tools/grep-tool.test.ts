import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./ripgrep-path', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./ripgrep-path')>()),
  ripgrepPath: vi.fn(async () => null),
}))
import { findRipgrep, ripgrepPath } from './ripgrep-path'
import { NewestFiles } from './file-order'
import { grepOptions, grepSearch, presentMatches, ripgrepArgs, splitGlobs } from './grep-tool'

const text = (r: { content: Array<{ text?: string }> }): string => r.content.map((c) => c.text ?? '').join('')

describe('ripgrep arguments (native Grep parity)', () => {
  it('searches hidden files, skips VCS dirs, caps long lines and passes every flag', () => {
    const o = grepOptions(
      { pattern: '-foo', path: '/repo', output_mode: 'content', glob: '*.{ts,tsx} *.rs,!gen/**', type: 'ts', '-i': true, multiline: true, '-C': 2 },
      '/repo',
    )
    if (typeof o === 'string') throw new Error(o)
    const args = ripgrepArgs(o)
    expect(args.slice(0, 3)).toEqual(['--hidden', '--max-columns', '500'])
    expect(args).toContain('!.git')
    expect(args.join(' ')).toContain('-i -n -U --multiline-dotall -C 2 --glob *.{ts,tsx} --glob *.rs --glob !gen/** --type ts')
    expect(args.slice(-4)).toEqual(['-e', '-foo', '--', o.searchPath])
  })

  it.each(['content', 'count', 'files_with_matches'])('orders %s before applying offset and head_limit', output_mode => {
    const options = grepOptions({ pattern: 'needle', path: '/repo', output_mode, offset: 20, head_limit: 20 }, '/repo')
    if (typeof options === 'string') throw new Error(options)
    const args = ripgrepArgs(options)
    if (output_mode === 'files_with_matches') expect(args).not.toContain('--sort')
    else expect(args.join(' ')).toContain('--sort path')
  })

  it('splits globs on whitespace and commas outside braces', () => {
    expect(splitGlobs('*.{ts,tsx}  a.js,b.js')).toEqual(['*.{ts,tsx}', 'a.js', 'b.js'])
  })

  it('rejects an unknown output_mode instead of guessing', () => {
    expect(grepOptions({ pattern: 'x', output_mode: 'lines' })).toMatch(/output_mode must be/)
  })
})

it('keeps the same newest paths as a full sort across batches and timestamp ties', () => {
  const files = Array.from({ length: 1027 }, (_, i) => ({ path: `p-${(733 * i) % 1027}`, mtime: i % 9 }))
  const expected = [...files].sort((a, b) => b.mtime - a.mtime || a.path.localeCompare(b.path)).map((f) => f.path)
  for (const limit of [0, 1, 21, 256, 610, 1500]) {
    const newest = new NewestFiles(limit)
    for (const f of files) newest.add(f.path, f.mtime)
    expect(newest.paths()).toEqual(limit ? expected.slice(0, limit) : expected)
  }
})

describe('ripgrep resolution', () => {
  const probe = (files: string[], which: string | null) => ({
    platform: 'win32' as const,
    env: {},
    execPath: 'C:\\K\\runtime\\kaminhost.exe',
    exists: (p: string) => files.includes(p),
    which: async () => which,
  })
  it('prefers the bundled binary next to the job runner, then PATH', async () => {
    expect(await findRipgrep(probe([path.join('C:\\K\\runtime', '..', 'rg.exe')], 'C:\\bin\\rg.exe'))).toBe(path.join('C:\\K\\runtime', '..', 'rg.exe'))
    expect(await findRipgrep(probe([], 'C:\\bin\\rg.exe'))).toBe('C:\\bin\\rg.exe')
    expect(await findRipgrep(probe([], null))).toBeNull()
  })
})

describe('fallback without ripgrep', () => {
  let dir = ''
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grep-fb-'))
    fs.mkdirSync(path.join(dir, 'src'))
    fs.mkdirSync(path.join(dir, '.github'))
    fs.writeFileSync(path.join(dir, 'src', 'a.ts'), 'needle one\nother\n')
    fs.writeFileSync(path.join(dir, 'src', 'b.rs'), 'needle two\n')
    fs.writeFileSync(path.join(dir, '.github', 'ci.yml'), 'needle three\n')
    fs.writeFileSync(path.join(dir, 'blob.bin'), Buffer.from([0x6e, 0x65, 0x65, 0x64, 0x6c, 0x65, 0]))
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('refuses arguments it cannot honour instead of ignoring them', async () => {
    expect(vi.mocked(ripgrepPath)).toBeDefined()
    for (const extra of [{ type: 'ts' }, { multiline: true }, { output_mode: 'content', '-C': 1 }]) {
      const r = await grepSearch({ pattern: 'needle', path: dir, ...extra })
      expect(r.isError).toBe(true)
      expect(text(r)).toContain('does not support')
    }
  })

  it('applies glob like ripgrep, searches hidden files, skips binaries and says it is a fallback', async () => {
    const all = text(await grepSearch({ pattern: 'needle', path: dir }))
    expect(all).toContain(path.join(dir, '.github', 'ci.yml'))
    expect(all).not.toContain('blob.bin')
    expect(all).toContain('ripgrep is not installed')
    const ts = text(await grepSearch({ pattern: 'needle', path: dir, glob: '*.ts' }))
    expect(ts).toContain(path.join(dir, 'src', 'a.ts'))
    expect(ts).not.toContain('b.rs')
    const content = text(await grepSearch({ pattern: 'needle', path: dir, glob: '*.rs', output_mode: 'content' }))
    expect(content).toContain(`${path.join(dir, 'src', 'b.rs')}:1:needle two`)
  })

  it('pages matching paths by modification time across the entire fallback walk', async () => {
    const deep = path.join(dir, 'src', 'deep')
    fs.mkdirSync(deep)
    const newest = path.join(deep, 'latest.txt')
    fs.writeFileSync(newest, 'needle')
    fs.utimesSync(newest, new Date('2030-01-01'), new Date('2030-01-01'))
    const answer = text(await grepSearch({ pattern: 'needle', path: dir, head_limit: 1 }))
    expect(answer).toContain(newest)
    expect(answer).toContain('Showing results with pagination')
    expect(answer).toContain('built-in fallback')
  })

  it('caps a dense file while collecting content from a directory', async () => {
    fs.writeFileSync(path.join(dir, 'dense.txt'), 'hit\n'.repeat(200_000))
    const answer = text(await grepSearch({ pattern: 'hit', path: dir, glob: '*.txt', output_mode: 'content', head_limit: 2 }))
    expect(answer).toContain('dense.txt:2:hit')
    expect(answer).not.toContain('dense.txt:3:hit')
    expect(answer).toContain('Showing results with pagination')
  })

  it('reports a missing path as an error', async () => {
    const r = await grepSearch({ pattern: 'x', path: path.join(dir, 'missing') })
    expect(r.isError).toBe(true)
  })
})

describe('presentMatches', () => {
  const cwd = path.join(os.tmpdir(), 'proj')
  it('heads files_with_matches with the native count line', () => {
    expect(presentMatches(['a', 'b'], { outputMode: 'files_with_matches', cwd })).toBe('Found 2 files\na\nb')
    expect(presentMatches(['a'], { outputMode: 'files_with_matches', cwd })).toBe('Found 1 file\na')
    expect(presentMatches([], { outputMode: 'files_with_matches', cwd })).toBe('')
  })
  it('names content and count paths under the working directory relative to it', () => {
    const inside = path.join(cwd, 'src', 'x.ts')
    const outside = path.join(os.tmpdir(), 'other', 'y.ts')
    expect(presentMatches([`${inside}:3:hit`, `${outside}:4:hit`], { outputMode: 'content', cwd })).toBe(
      `${path.join('src', 'x.ts')}:3:hit\n${outside}:4:hit`,
    )
    expect(presentMatches([`${inside}:2`], { outputMode: 'count', cwd: '' })).toBe(`${inside}:2`)
  })
})
