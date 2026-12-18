import { testDirectorySync } from '../../../test-support/test-directory.mts'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { configurationTransaction } from './configuration-transaction'
import { getUserSyncDir } from './storage'

const validate = vi.fn()
vi.mock('../pty/engine-drivers', () => ({
  engineDrivers: () => [{ id: 'antigravity', userConfiguration: { validate } }],
}))
vi.mock('../engine/engine-enablement', () => ({ engineEnabled: () => true }))
vi.mock('../logging', () => ({ warnLog: vi.fn(), debugLog: vi.fn() }))

const token = '1234567890abcdef'
let root: string
beforeEach(() => {
  root = testDirectorySync(path.join(os.tmpdir(), 'bridge-publication-'))
  vi.stubEnv('BRIDGE_SYNC_BASE', root)
})
afterEach(() => {
  vi.restoreAllMocks()
  validate.mockReset()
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
    transaction.dispose()
  }
  expect(fs.readFileSync(path.join(user, 'skills/old.md'), 'utf8')).toBe('old')
})

it('reads new bytes once, reuses validation only for the same project and repairs subsequent disk edits', async () => {
  const read = vi.spyOn(fsp, 'readFile')
  const first = await configurationTransaction(token, undefined, 'payload')
  try {
    fs.writeFileSync(path.join(first.directory, 'settings.json'), 'original')
    expect(await first.commit()).toBe(true)
    expect(read).toHaveBeenCalledTimes(1)
    expect(first.validation('antigravity', '')).toBe('accepted')
    expect(first.validation('antigravity', '/other')).toBeUndefined()
    expect(first.validation('claude', '')).toBeUndefined()
  } finally {
    first.dispose()
  }
  const file = path.join(getUserSyncDir(token), 'settings.json')
  const original = fs.statSync(file)
  fs.writeFileSync(file, 'modified')
  fs.utimesSync(file, original.atime, original.mtime)
  const next = await configurationTransaction(token, undefined, 'payload')
  try {
    expect(next.unchanged).toBe(false)
  } finally {
    next.dispose()
  }
})

it('never reports a failed validation as approved', async () => {
  validate.mockImplementationOnce(() => {
    throw new Error('unsupported')
  })
  const tx = await configurationTransaction(token, '/rejected')
  try {
    fs.writeFileSync(path.join(tx.directory, 'settings.json'), '{}')
    await tx.commit()
    expect(tx.validation('antigravity', '/rejected')).toBe('rejected')
    expect(tx.configurationErrors[0]?.error).toContain('unsupported')
  } finally {
    tx.dispose()
  }
})
