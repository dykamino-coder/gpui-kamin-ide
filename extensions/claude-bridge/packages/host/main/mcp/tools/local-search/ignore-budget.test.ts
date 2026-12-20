import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { dirRules, ignoreContext } from './rg-ignore'

let root: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'grep-rules-'))
  vi.spyOn(os, 'homedir').mockReturnValue(root)
  vi.stubEnv('XDG_CONFIG_HOME', path.join(root, '.config'))
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  fs.rmSync(root, { recursive: true, force: true })
})

it.each(['.ignore', '.rgignore', '.gitignore'])('defers oversized %s before reading its contents', name => {
  const file = path.join(root, name)
  fs.writeFileSync(file, '#'.repeat(128 * 1024))
  const read = vi.spyOn(fs, 'readSync')
  const whole = vi.spyOn(fs, 'readFileSync')
  expect(dirRules(root, true, [name])).toBeUndefined()
  expect(whole).not.toHaveBeenCalled()
  expect(read).not.toHaveBeenCalled()
})

it('defers oversized git config without treating unreadable rules as absent', () => {
  fs.mkdirSync(path.join(root, '.git'))
  expect(ignoreContext(root)?.useGit).toBe(true)
  fs.writeFileSync(path.join(root, '.gitconfig'), '#'.repeat(128 * 1024))
  expect(ignoreContext(root)).toBeNull()
})

it('keeps small rules and declines special files before opening them', () => {
  fs.writeFileSync(path.join(root, '.ignore'), '*.js\n')
  expect(dirRules(root, false)?.kinds[1]).toHaveLength(1)
  fs.mkdirSync(path.join(root, '.rgignore'))
  const open = vi.spyOn(fs, 'openSync')
  expect(dirRules(root, false)).toBeUndefined()
  expect(open).not.toHaveBeenCalled()
})
