import { testDirectorySync } from '../../../test-support/test-directory.mts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getProjectSyncDir, getUserSyncDir } from './storage'
import { configurationTransaction } from './configuration-transaction'

vi.mock('../pty/engine-drivers', () => ({ engineDrivers: () => [] }))
vi.mock('../logging', () => ({ warnLog: vi.fn(), debugLog: vi.fn() }))

const roots: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

function setup() {
  const root = testDirectorySync(path.join(os.tmpdir(), 'audfix1-config-'))
  roots.push(root)
  vi.stubEnv('BRIDGE_SYNC_BASE', root)
  return '0123456789abcdef'
}

function tree(directory: string, value: string) {
  fs.mkdirSync(path.join(directory, 'nested'), { recursive: true })
  fs.writeFileSync(path.join(directory, 'settings.json'), value)
  fs.writeFileSync(path.join(directory, 'nested', 'rules.md'), value)
}

function contents(directory: string) {
  return [
    fs.readFileSync(path.join(directory, 'settings.json'), 'utf8'),
    fs.readFileSync(path.join(directory, 'nested', 'rules.md'), 'utf8'),
  ]
}

describe('configuration publication recovery', () => {
  it('recovers complete trees at every publication boundary for user and project readers, repeatedly', () => {
    const token = setup()
    for (const project of [undefined, '/workspace']) {
      const read = () => (project ? getProjectSyncDir(token, project) : getUserSyncDir(token))
      const destination = read()
      for (let boundary = 0; boundary < 4; boundary++) {
        tree(destination, 'old')
        const candidate = `${destination}.candidate-test`
        const backup = `${destination}.previous`
        tree(candidate, 'new')
        if (boundary >= 1) fs.renameSync(destination, backup)
        if (boundary >= 2) fs.renameSync(candidate, destination)
        if (boundary >= 3) fs.rmSync(backup, { recursive: true })
        for (let restart = 0; restart < 3; restart++) {
          expect(contents(read())).toEqual(boundary >= 2 ? ['new', 'new'] : ['old', 'old'])
        }
        expect(fs.existsSync(backup)).toBe(false)
        fs.rmSync(candidate, { recursive: true, force: true })
      }
    }
  })

  it('recovers the old tree after publication and rollback both fail, then accepts the next transaction', async () => {
    const token = setup()
    const destination = getUserSyncDir(token)
    tree(destination, 'old')
    const transaction = await configurationTransaction(token)
    tree(transaction.directory, 'new')
    const rename = fs.renameSync.bind(fs)
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (to === destination) throw new Error('publication interrupted')
      return rename(from, to)
    })
    await expect(transaction.commit()).rejects.toThrow('publication interrupted')
    vi.restoreAllMocks()
    transaction.dispose()
    expect(contents(getUserSyncDir(token))).toEqual(['old', 'old'])
    const next = await configurationTransaction(token)
    tree(next.directory, 'next')
    expect(await next.commit()).toBe(true)
    next.dispose()
    expect(contents(getUserSyncDir(token))).toEqual(['next', 'next'])
  })
})
