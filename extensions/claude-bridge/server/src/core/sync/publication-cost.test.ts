import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { configurationTransaction } from './configuration-transaction'
import { getProjectSyncDir, getUserSyncDir } from './storage'

vi.mock('../logging', () => ({ warnLog: vi.fn(), debugLog: vi.fn() }))

const token = '1234567890abcdef'
let root: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-publication-'))
  vi.stubEnv('BRIDGE_SYNC_BASE', root)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  fs.rmSync(root, { recursive: true, force: true })
})

it('omits replaced roots from staging without touching the published configuration', async () => {
  const user = getUserSyncDir(token)
  for (const dir of ['skills', 'rules', 'agents', 'commands', 'plugins', 'custom/skills']) {
    fs.mkdirSync(path.join(user, dir), { recursive: true })
    fs.writeFileSync(path.join(user, dir, 'old.md'), 'old')
  }
  const transaction = await configurationTransaction(token, undefined, 'x', { skills: {} })
  try {
    expect(fs.readdirSync(transaction.directory).sort()).toEqual(['custom', 'rules'])
    expect(fs.readFileSync(path.join(transaction.directory, 'custom/skills/old.md'), 'utf8')).toBe('old')
    expect(fs.readFileSync(path.join(transaction.previousSkills, 'old.md'), 'utf8')).toBe('old')
  } finally {
    await transaction.dispose()
  }
  expect(fs.readFileSync(path.join(user, 'skills/old.md'), 'utf8')).toBe('old')
})

it('reads new bytes once and repairs subsequent disk edits', async () => {
  const read = vi.spyOn(fsp, 'readFile')
  const first = await configurationTransaction(token, undefined, 'payload')
  try {
    fs.writeFileSync(path.join(first.directory, 'settings.json'), 'original')
    expect(await first.commit([])).toBe(true)
    expect(read).toHaveBeenCalledTimes(1)
  } finally {
    await first.dispose()
  }
  const file = path.join(getUserSyncDir(token), 'settings.json')
  const original = fs.statSync(file)
  fs.writeFileSync(file, 'modified')
  fs.utimesSync(file, original.atime, original.mtime)
  const next = await configurationTransaction(token, undefined, 'payload')
  try {
    expect(next.unchanged).toBe(false)
  } finally {
    await next.dispose()
  }
})

it('looks at the folders of the open chats only, however many are published', async () => {
  const publish = async (project: string | undefined, name: string, open: string[]) => {
    const transaction = await configurationTransaction(token, project)
    try {
      fs.writeFileSync(path.join(transaction.directory, name), 'x')
      await transaction.commit(open)
      return transaction
    } finally {
      await transaction.dispose()
    }
  }
  for (const project of ['/open', '/closed-1', '/closed-2']) await publish(project, 'settings.json', [])
  const read = vi.spyOn(fsp, 'readdir')
  const user = await publish(undefined, 'CLAUDE.md', ['/open'])
  expect(user.revision('/open')).toBeDefined()
  expect(user.revision('/closed-1')).toBeUndefined()
  const looked = read.mock.calls
    .map(([dir]) => String(dir))
    .filter((dir) => dir.includes(`${path.sep}projects${path.sep}`))
  expect(new Set(looked)).toEqual(new Set([getProjectSyncDir(token, '/open')]))
})
