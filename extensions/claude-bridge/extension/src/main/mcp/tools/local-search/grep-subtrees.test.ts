import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { grepOptions, ripgrepArgs, splitGlobs } from '../grep-tool'
import { localGrep } from '@kamin/bridge-host/main/mcp/tools/local-search/local-grep'

const input = { pattern: 'synthetic', glob: '!**/node_modules/**' }
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it.each([
  [input.glob, 'node_modules'],
  ['*.ts !**/node_modules/**', 'wanted.ts'],
  ['*.{ts,tsx},!**/node_modules/**', 'wanted.ts'],
])('prunes packages without excluding a regular file for %s', (glob, filename) => {
  vi.stubEnv('RIPGREP_CONFIG_PATH', '')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grep-subtrees-'))
  try {
    const deps = path.join(root, 'module', 'node_modules')
    for (let i = 0; i < 20; i++) fs.mkdirSync(path.join(deps, String(i)), { recursive: true })
    const file = path.join(root, filename)
    fs.writeFileSync(file, 'synthetic')
    if (glob !== input.glob) fs.writeFileSync(path.join(root, 'other.js'), 'synthetic')
    const o = grepOptions({ ...input, glob, path: root })
    if (typeof o === 'string') throw new Error(o)
    expect(localGrep({ ...o, vcsDirectories: [], maxColumns: 500 }, {
      entries: 5, bytes: 256, deadline: Infinity,
    })?.stdout).toBe(file + '\n')
    expect(ripgrepArgs(o)).toContain('!**/node_modules/')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

it('splits adjacent patterns while retaining commas in alternatives, classes and escapes', () => {
  expect(splitGlobs('*.{ts,tsx},!**/node_modules/**,a[,b],x\\,y  ,*.{c,h}')).toEqual([
    '*.{ts,tsx}', '!**/node_modules/**', 'a[,b]', 'x\\,y', '*.{c,h}',
  ])
})

it('preserves later inclusions and external configurations', () => {
  vi.stubEnv('RIPGREP_CONFIG_PATH', '')
  const mixed = grepOptions({ ...input, glob: input.glob + ' **/node_modules/keep.txt' })
  const plain = grepOptions(input)
  if (typeof mixed === 'string' || typeof plain === 'string') throw new Error('invalid fixture')
  expect(ripgrepArgs(mixed)).not.toContain('!**/node_modules/')
  vi.stubEnv('RIPGREP_CONFIG_PATH', 'config')
  expect(ripgrepArgs(plain)).not.toContain('!**/node_modules/')
})

it('preserves matches under cwd when the search starts above an excluded directory', () => {
  vi.stubEnv('RIPGREP_CONFIG_PATH', '')
  const root = process.cwd()
  const o = grepOptions({ ...input, path: root })
  if (typeof o === 'string') throw new Error(o)
  vi.spyOn(process, 'cwd').mockReturnValue(path.join(root, 'node_modules', 'dep'))
  expect(ripgrepArgs(o)).not.toContain('!**/node_modules/')
})
