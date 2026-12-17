import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { deflateSync } from 'node:zlib'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { executeTool } from '../executor'

vi.mock('vscode', () => ({}))

let cwd: string
let linked: string
let seed: string
const exec = promisify(execFile)
const pending = new Set<Promise<unknown>>()
function track<T>(task: Promise<T>) {
  pending.add(task)
  void task.then(
    () => pending.delete(task),
    () => pending.delete(task),
  )
  return task
}
async function drain() {
  while (pending.size) await Promise.allSettled([...pending])
}
async function gitAt(dir: string, ...args: string[]) {
  const { stdout } = await track(exec('git', args, { cwd: dir, windowsHide: true, encoding: 'utf8' }))
  return stdout.trim()
}
function git(...args: string[]) {
  return gitAt(cwd, ...args)
}
function remove(dir: string, prefix: string) {
  if (path.dirname(path.resolve(dir)) !== path.resolve(os.tmpdir()) || !path.basename(dir).startsWith(prefix))
    throw new Error('Unexpected Git fixture cleanup path')
  return rm(dir, { recursive: true, force: true })
}
beforeAll(async () => {
  seed = await mkdtemp(path.join(os.tmpdir(), 'bridge git-seed-'))
  for (const key of Object.keys(process.env)) {
    if (/^GIT_/i.test(key)) vi.stubEnv(key, undefined)
  }
  vi.stubEnv('GIT_CONFIG_GLOBAL', process.platform === 'win32' ? 'NUL' : '/dev/null')
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  // Build the immutable seed directly. Native Git is exercised by the tool,
  // not by three unrelated init/add/commit processes in every fixture.
  const metadata = path.join(seed, '.git')
  await mkdir(path.join(metadata, 'refs', 'heads'), { recursive: true })
  async function object(type: string, content: Buffer) {
    const bytes = Buffer.concat([Buffer.from(`${type} ${content.length}\0`), content])
    const hash = createHash('sha1').update(bytes).digest('hex')
    const directory = path.join(metadata, 'objects', hash.slice(0, 2))
    await mkdir(directory, { recursive: true })
    await writeFile(path.join(directory, hash.slice(2)), deflateSync(bytes))
    return hash
  }
  const blob = await object('blob', Buffer.from('ignored.txt\n'))
  const tree = await object('tree', Buffer.concat([Buffer.from('100644 .gitignore\0'), Buffer.from(blob, 'hex')]))
  const identity = 'Fixture <test@example.invalid> 1700000000 +0000'
  const commit = await object(
    'commit',
    Buffer.from(`tree ${tree}\nauthor ${identity}\ncommitter ${identity}\n\nFixture\n`),
  )
  await writeFile(path.join(metadata, 'HEAD'), 'ref: refs/heads/main\n')
  await writeFile(path.join(metadata, 'refs', 'heads', 'main'), `${commit}\n`)
  await writeFile(
    path.join(metadata, 'config'),
    '[core]\nrepositoryformatversion = 0\nbare = false\nfilemode = false\n',
  )
  await writeFile(path.join(seed, '.gitignore'), 'ignored.txt\n')
})
beforeEach(async () => {
  // Copy an immutable committed repository. Each case owns its index, refs and
  // linked worktree; do not repeatedly launch init/add/commit in its hook.
  cwd = await mkdtemp(path.join(os.tmpdir(), 'bridge git-'))
  await track(cp(seed, cwd, { recursive: true }))
})
beforeEach(async () => {
  const created = await track(executeTool('EnterWorktree', { name: 'sample' }, { cwd }))
  expect(created.isError, created.content[0]?.text).toBeFalsy()
  linked = path.join(cwd, '.claude', 'worktrees', 'sample')
})
afterEach(async () => {
  await drain()
  if (cwd) await remove(cwd, 'bridge git-')
})
afterAll(async () => {
  await drain()
  vi.unstubAllEnvs()
  if (seed) await remove(seed, 'bridge git-seed-')
})

function exit(extra: Record<string, unknown> = {}) {
  return track(executeTool('ExitWorktree', { path: linked, ...extra }, { cwd }))
}

const changes = ['.gitignore', 'untracked.txt', 'ignored.txt']

it.each(changes)('refuses removal and preserves local changes in %s', async (file) => {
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
  const [branch, head] = (await git('rev-parse', 'refs/heads/worktree/sample', 'HEAD')).split(/\r?\n/)
  expect(branch).toBe(head)
})

it('rejects malformed flags and still permits ordinary clean removal', async () => {
  expect((await exit({ force: 'false' })).isError).toBe(true)
  expect((await exit()).isError).toBeFalsy()
})

it('still checks branch identity on forced removal', async () => {
  await git('-C', linked, 'switch', '-q', '--detach')
  expect((await exit({ force: true })).isError).toBe(true)
  expect(await git('worktree', 'list', '--porcelain')).toContain('detached')
})
