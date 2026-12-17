import { execFileSync } from 'node:child_process'
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { executeTool } from '../executor'

vi.mock('vscode', () => ({}))

let cwd: string
let linked: string
function git(...args: string[]) {
  return execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8' }).trim()
}
beforeEach(async () => {
  cwd = await mkdtemp(path.join(os.tmpdir(), 'bridge git-'))
  for (const key of Object.keys(process.env)) {
    if (/^GIT_/i.test(key)) vi.stubEnv(key, undefined)
  }
  vi.stubEnv('GIT_CONFIG_GLOBAL', process.platform === 'win32' ? 'NUL' : '/dev/null')
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  git('init', '-q', '-b', 'main')
  await writeFile(path.join(cwd, '.gitignore'), 'ignored.txt\n')
  git('add', '.gitignore')
  git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Fixture')
  const created = await executeTool('EnterWorktree', { name: 'sample' }, { cwd })
  expect(created.isError, created.content[0]?.text).toBeFalsy()
  linked = path.join(cwd, '.claude', 'worktrees', 'sample')
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(cwd, { recursive: true, force: true, maxRetries: 5 })
})

function exit(extra: Record<string, unknown> = {}) {
  return executeTool('ExitWorktree', { path: linked, ...extra }, { cwd })
}

const changes = ['.gitignore', 'untracked.txt', 'ignored.txt']

it.each(changes)('refuses removal and preserves local changes in %s', async file => {
  const local = path.join(linked, file)
  await writeFile(local, 'pending')
  const result = await exit()
  expect(result.isError).toBe(true)
  expect(result.content[0]?.text).toContain('local changes')
  expect(await readFile(local, 'utf8')).toBe('pending')
})

it('explicit discard removes tracked, untracked and ignored changes but keeps the branch', async () => {
  // Keep the ignore rule effective while changing the tracked file.
  await writeFile(path.join(linked, '.gitignore'), 'ignored.txt\n# changed\n')
  await writeFile(path.join(linked, 'untracked.txt'), 'pending')
  await writeFile(path.join(linked, 'ignored.txt'), 'pending')
  expect((await exit({ force: true })).isError).toBeFalsy()
  await expect(lstat(linked)).rejects.toMatchObject({ code: 'ENOENT' })
  const [branch, head] = git('rev-parse', 'refs/heads/worktree/sample', 'HEAD').split(/\r?\n/)
  expect(branch).toBe(head)
})

it('rejects malformed flags and still permits ordinary clean removal', async () => {
  expect((await exit({ force: 'false' })).isError).toBe(true)
  expect((await exit()).isError).toBeFalsy()
})

it('still checks branch identity on forced removal', async () => {
  git('-C', linked, 'switch', '-q', '--detach')
  expect((await exit({ force: true })).isError).toBe(true)
  expect(git('worktree', 'list', '--porcelain')).toContain('detached')
})
