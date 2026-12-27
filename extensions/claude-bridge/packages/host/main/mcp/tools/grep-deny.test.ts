import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

type Engine = 'local' | 'ripgrep' | 'fallback'
const engine = vi.hoisted(() => ({ current: 'local' as Engine }))

// Each Grep engine (in-process, ripgrep, fast-glob fallback) is forced in turn.
vi.mock('./local-search/local-grep', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./local-search/local-grep')>()
  return {
    ...actual,
    localGrep: (...args: Parameters<typeof actual.localGrep>) =>
      engine.current === 'local' ? actual.localGrep(...args) : null,
  }
})
vi.mock('./ripgrep-path', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ripgrep-path')>()
  return { ...actual, ripgrepPath: async () => (engine.current === 'fallback' ? null : actual.ripgrepPath()) }
})

import { ripgrepPath } from './ripgrep-path'
import { deniedLineFilter, grepOptions, grepSearch } from './grep-tool'
import { globSearch } from './file-system'
import { clearUserDenyRuleCache } from '../user-deny-rules'

const text = (r: { content: Array<{ text?: string }> }): string => r.content.map((c) => c.text ?? '').join('')

let home = ''
let cwd = ''
let homeSpy: { mockRestore: () => void } | undefined

beforeAll(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-grep-deny-home-'))
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-grep-deny-cwd-'))
  homeSpy = vi.spyOn(os, 'homedir').mockReturnValue(home)
  fs.mkdirSync(path.join(cwd, '.claude'))
  fs.writeFileSync(
    path.join(cwd, '.claude', 'settings.json'),
    JSON.stringify({ permissions: { deny: ['Read(.env)'] } }),
  )
  fs.writeFileSync(path.join(cwd, '.env'), 'SECRET=root\n')
  fs.mkdirSync(path.join(cwd, 'sub'))
  fs.writeFileSync(path.join(cwd, 'sub', '.env'), 'SECRET=nested\n')
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'SECRET=public\n')
  fs.writeFileSync(path.join(cwd, '.env-prod'), 'SECRET=prod\n')
  fs.mkdirSync(path.join(cwd, 'clean'))
  fs.writeFileSync(path.join(cwd, 'clean', 'b.txt'), 'SECRET=clean\n')
  clearUserDenyRuleCache()
})

afterAll(() => {
  homeSpy?.mockRestore()
  clearUserDenyRuleCache()
  // A search process that just ended may still hold a fixture file on Windows.
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
})

const grep = async (input: Record<string, unknown>) => text(await grepSearch({ pattern: 'SECRET', ...input }, { cwd }))
const hasRipgrep = async () => {
  engine.current = 'ripgrep'
  return (await ripgrepPath()) !== null
}

describe.each(['local', 'ripgrep', 'fallback'] as const)('Grep with a Read deny rule (%s engine)', { timeout: 30_000 }, (name) => {
  it('counts allowed lines only for the page and its lookahead', async () => {
    if (name === 'ripgrep' && !(await hasRipgrep())) return
    engine.current = name
    const page = await grep({ path: cwd, output_mode: 'content', head_limit: 2 })
    expect(page.match(/SECRET=(public|prod|clean)/g)).toHaveLength(2)
    expect(page).not.toMatch(/SECRET=(root|nested)/)
    expect(page).toContain('pagination = limit: 2')
  })

  it('never returns lines, names or counts of denied files when searching their directory', async () => {
    if (name === 'ripgrep' && !(await hasRipgrep())) return
    engine.current = name
    const content = await grep({ path: cwd, output_mode: 'content' })
    expect(content).toContain('SECRET=public')
    expect(content).toContain('SECRET=prod')
    expect(content).not.toContain('SECRET=root')
    expect(content).not.toContain('SECRET=nested')

    const files = (await grep({ path: cwd })).split('\n').map((l) => path.basename(l.trim()))
    expect(files).toContain('a.txt')
    expect(files).toContain('.env-prod')
    expect(files).not.toContain('.env')

    // Denied matches must not displace readable results or consume the lookahead.
    const future = new Date(Date.now() + 60_000)
    for (const dir of [cwd, path.join(cwd, 'sub')]) fs.utimesSync(path.join(dir, '.env'), future, future)
    const page = await grep({ path: cwd, output_mode: 'files_with_matches', head_limit: 2 })
    expect(page).toContain('Found 2 files')
    expect(page).toContain('pagination = limit: 2')
    expect(page).not.toMatch(/\.env(?:\r?\n|$)/)

    const counts = await grep({ path: cwd, output_mode: 'count' })
    expect(counts).toContain('a.txt:1')
    expect(counts).not.toMatch(/(^|[\\/])\.env:\d/m)
  })

  it('applies a glob such as .e* without returning the denied file', async () => {
    if (name === 'ripgrep' && !(await hasRipgrep())) return
    engine.current = name
    const content = await grep({ path: cwd, glob: '.e*', output_mode: 'content' })
    expect(content).toContain('SECRET=prod')
    expect(content).not.toContain('SECRET=root')
    expect(content).not.toContain('SECRET=nested')
  })

  it('leaves a search of a directory without denied files unchanged', async () => {
    if (name === 'ripgrep' && !(await hasRipgrep())) return
    engine.current = name
    expect(await grep({ path: path.join(cwd, 'clean'), output_mode: 'content' })).toContain('SECRET=clean')
    expect(await grep({ path: path.join(cwd, 'clean') })).toContain('b.txt')
  })
})

describe('Grep context lines with a Read deny rule', () => {
  it('drops context lines of a denied file and keeps a file whose name extends it', async () => {
    if (!(await hasRipgrep())) return
    const content = await grep({ path: cwd, output_mode: 'content', '-C': 1 })
    expect(content).toContain('SECRET=prod')
    expect(content).not.toContain('SECRET=root')
  })

  it('checks an ambiguous prefix without a synchronous stat and reuses the file result', async () => {
    const o = grepOptions({ pattern: 'x', path: cwd, output_mode: 'content' }, cwd)
    if (typeof o === 'string') throw new Error(o)
    const file = path.join(cwd, 'a.txt')
    const deny = deniedLineFilter(o, p => p !== file)
    const sync = vi.spyOn(fs, 'statSync')
    const stat = vi.spyOn(fs.promises, 'stat')
    try {
      const hidden = await Promise.all([deny(file + ':1:hit:2:more'), deny(file + ':2:hit:3:more')])
      expect(hidden).toEqual([false, false])
      expect(sync).not.toHaveBeenCalledWith(file)
      expect(stat.mock.calls.filter(([p]) => p === file)).toHaveLength(1)
    } finally {
      sync.mockRestore()
      stat.mockRestore()
    }
  })

  it('reads the path off ripgrep line formats exactly', async () => {
    const o = grepOptions({ pattern: 'x', path: cwd, output_mode: 'content', '-C': 1 }, cwd)
    if (typeof o === 'string') throw new Error(o)
    const denied = deniedLineFilter(o, (file) => path.basename(file) === '.env')
    expect(await denied(`${path.join(cwd, '.env')}:3:x`)).toBe(true)
    expect(await denied(`${path.join(cwd, '.env')}-4-context`)).toBe(true)
    expect(await denied(`${path.join(cwd, '.env-prod')}:3:x`)).toBe(false)
    expect(await denied(`${path.join(cwd, '.env-prod')}-2-y`)).toBe(false)
    expect(await denied('--')).toBe(false)
  })
})

describe('Glob with a Read deny rule', () => {
  it('does not list denied files', async () => {
    const all = text(await globSearch({ pattern: '**/*', path: cwd }, { cwd }))
    expect(all).toContain('a.txt')
    expect(all).toContain('.env-prod')
    expect(all.split('\n').map((l) => path.basename(l.trim()))).not.toContain('.env')
    expect(text(await globSearch({ pattern: '**/.env', path: cwd }, { cwd }))).toBe('No files found')
  })
})
