import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { grepOptions, ripgrepArgs } from '../grep-tool'
import { localGrep } from './local-grep'

const input = { pattern: 'synthetic', glob: '!**/node_modules/**' }
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it('prunes a dependency directory before enumerating packages and keeps a file with the same name', () => {
  vi.stubEnv('RIPGREP_CONFIG_PATH', '')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grep-subtrees-'))
  try {
    const deps = path.join(root, 'module', 'node_modules')
    for (let i = 0; i < 20; i++) fs.mkdirSync(path.join(deps, String(i)), { recursive: true })
    const regularFile = path.join(root, 'node_modules')
    fs.writeFileSync(regularFile, 'synthetic')
    const o = grepOptions({ ...input, path: root })
    if (typeof o === 'string') throw new Error(o)
    expect(localGrep({ ...o, vcsDirectories: [], maxColumns: 500 }, {
      entries: 5, bytes: 256, deadline: Infinity,
    })?.stdout).toBe(regularFile + '\n')
    expect(ripgrepArgs(o)).toContain('!**/node_modules/')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

it('leaves traversal to ripgrep for mixed rules and external configurations', () => {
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
