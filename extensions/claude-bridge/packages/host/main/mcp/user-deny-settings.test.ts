import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { clearUserDenyRuleCache, findMatchingUserDenyRule } from './user-deny-rules'

const dirs: string[] = []
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-settings-'))
  dirs.push(root)
  const file = path.join(root, 'settings.json')
  const check = (name: string) => findMatchingUserDenyRule('Read', { file_path: path.join(root, name) }, root, {
    settingsFiles: [file], homeDir: root,
  })
  const write = (target: string, name: string) => {
    fs.writeFileSync(target, JSON.stringify({ permissions: { deny: ['Read(' + name + ')'] } }))
    fs.utimesSync(target, 1, 1)
  }
  return { file, write, check }
}

afterEach(() => {
  vi.restoreAllMocks()
  clearUserDenyRuleCache()
  for (const root of dirs.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

it('observes an atomic replacement of the same length and timestamp', () => {
  const { file, write, check } = fixture()
  expect(check('a.txt')).toBeNull()
  write(file, 'a.txt')
  expect(check('a.txt')).toBe('Read(a.txt)')
  write(file + '.tmp', 'b.txt')
  fs.renameSync(file + '.tmp', file)
  expect(check('b.txt')).toBe('Read(b.txt)')
  expect(check('a.txt')).toBeNull()
  fs.unlinkSync(file)
  expect(check('b.txt')).toBeNull()
})

it('retries a transient read failure rather than caching empty permissions', () => {
  const { file, write, check } = fixture()
  write(file, 'a.txt')
  vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => { throw new Error('busy') })
  check('a.txt')
  expect(check('a.txt')).toBe('Read(a.txt)')
})

it('retains the last valid rules while a settings write is incomplete', () => {
  const { file, write, check } = fixture()
  write(file, 'a.txt')
  expect(check('a.txt')).toBe('Read(a.txt)')
  fs.writeFileSync(file, '{')
  expect(check('a.txt')).toBe('Read(a.txt)')
  write(file, 'beta.txt')
  expect(check('a.txt')).toBeNull()
  expect(check('beta.txt')).toBe('Read(beta.txt)')
})
