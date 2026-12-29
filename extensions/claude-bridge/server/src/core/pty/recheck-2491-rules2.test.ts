import 'reflect-metadata'
import { expect, it, vi, afterEach, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { syncedRules, fileOfCall } from './rule-files'
import { invalidateRules } from '../sync/rule-index'
const paths = vi.hoisted(() => ({ root: '' }))
vi.mock('../sync/storage', () => ({
  getUserSyncDir: () => paths.root,
  getProjectSyncDir: () => path.join(paths.root, 'project'),
}))
beforeEach(() => {
  paths.root = fs.mkdtempSync(path.join(os.tmpdir(), 'rule-recheck-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  invalidateRules(paths.root)
  fs.rmSync(paths.root, { recursive: true, force: true, maxRetries: 4 })
})
it.each(['user', 'project'])('retry %s after a transient open failure', (owner) => {
  const d = path.join(paths.root, owner === 'user' ? '' : 'project', 'rules')
  const p = path.join(d, 'a.md')
  fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(p, 'RULE')
  const spy = vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => {
    throw Object.assign(new Error('fault'), { code: 'EIO' })
  })
  const reject = vi.fn()
  expect(syncedRules('me', '/work', reject)).toEqual([])
  expect(spy).toHaveBeenCalledWith(p, 'utf8')
  expect(reject).toHaveBeenCalled()
  spy.mockRestore()
  expect(syncedRules('me', '/work').map((x) => x.text)).toEqual(['RULE'])
})
const result = { content: [{ type: 'text', text: ' 1 first\n 2 second\n' }] }
it.each(['cat -n 1 src/a.ts', 'cat -n 12 src/b.ts'])('two files: %s', (command) => {
  expect(fileOfCall('Bash', { command }, result)).toBeUndefined()
})
it.each(['cat -- -A.ts', 'head -n2 src/a.ts', 'cat src/a\\ b.ts'])('one literal file: %s', (command) => {
  expect(fileOfCall('Bash', { command }, result)).toBe(
    command.includes('--') ? '-A.ts' : command.includes('\\') ? 'src/a b.ts' : 'src/a.ts',
  )
})
it('ordinary single file', () => expect(fileOfCall('Bash', { command: 'cat src/a.ts' }, result)).toBe('src/a.ts'))
it('retries a failed directory listing without publication', () => {
  const dir = path.join(paths.root, 'rules')
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, 'a.md'), 'RULE')
  const spy = vi.spyOn(fs, 'readdirSync').mockImplementationOnce(() => {
    throw Object.assign(new Error('fault'), { code: 'EIO' })
  })
  expect(syncedRules('me', undefined)).toEqual([])
  spy.mockRestore()
  expect(syncedRules('me', undefined).map((x) => x.text)).toEqual(['RULE'])
})
it.each(['cat -n 1', 'head -n 2 1', 'tail -n2 1'])('one numeric filename: %s', (command) => {
  expect(fileOfCall('Bash', { command }, result)).toBe('1')
})
