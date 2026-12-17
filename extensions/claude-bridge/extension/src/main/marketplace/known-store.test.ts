import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// known_marketplaces.json is shared with the Claude Code CLI: Bridge must never
// replace it with an empty or stale copy.

let release: (() => void) | undefined
vi.mock('@kamin/bridge-host/main/lib/git-async', () => ({
  runGit: () => new Promise(resolve => { release = () => resolve({ stdout: 'Updating 1..2', stderr: '', code: 0 }) }),
}))
vi.mock('../plugins/sub-clone', () => ({ pullAllSubClones: async () => [], syncPluginCacheFromSubClone: () => ({ ok: true }) }))

let home = ''
let before: { HOME?: string; USERPROFILE?: string } = {}
const file = () => join(home, '.claude', 'plugins', 'known_marketplaces.json')
const write = (data: unknown) => { mkdirSync(join(home, '.claude', 'plugins'), { recursive: true }); writeFileSync(file(), JSON.stringify(data)) }
const entry = (name: string) => {
  const installLocation = join(home, 'checkouts', name)
  mkdirSync(installLocation, { recursive: true })
  return { source: { source: 'git', url: 'https://example.invalid/repo.git' }, installLocation, lastUpdated: '2026-01-01T00:00:00.000Z' }
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'known-store-'))
  before = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = home
  process.env.USERPROFILE = home
})
afterEach(() => {
  for (const key of ['HOME', 'USERPROFILE'] as const) {
    if (before[key] === undefined) delete process.env[key]
    else process.env[key] = before[key]
  }
  rmSync(home, { recursive: true, force: true })
})

describe('known marketplaces file', () => {
  it('an unreadable file is an error, never an empty list that the next write would save', async () => {
    const { readKnownMarketplaces } = await import('@kamin/bridge-host/main/marketplace/known-store')
    expect(readKnownMarketplaces()).toEqual({})
    mkdirSync(join(home, '.claude', 'plugins'), { recursive: true })
    writeFileSync(file(), '{ half written')
    expect(() => readKnownMarketplaces()).toThrow(/could not be read/)
    expect(readFileSync(file(), 'utf8')).toBe('{ half written')
  })

  it('is replaced whole: no temporary file is left and a failed write keeps the previous file', async () => {
    const { writeKnownMarketplaces } = await import('@kamin/bridge-host/main/marketplace/known-store')
    write({ kept: entry('kept') })
    const previous = readFileSync(file(), 'utf8')
    const fs = await import('node:fs')
    const rename = vi.spyOn(fs.default, 'renameSync').mockImplementationOnce(() => { throw new Error('EPERM') })
    expect(() => writeKnownMarketplaces({})).toThrow(/EPERM/)
    rename.mockRestore()
    expect(readFileSync(file(), 'utf8')).toBe(previous)
    expect(readdirSync(join(home, '.claude', 'plugins')).filter(name => name !== 'known_marketplaces.json')).toEqual([])
  })

  it('a refresh keeps what another writer changed while the pull was running', async () => {
    const { refreshMarketplaceOnce } = await import('./refresh')
    write({ slow: entry('slow') })
    const pending = refreshMarketplaceOnce('slow')
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    // The CLI (or another window) adds a marketplace during the pull.
    const current = JSON.parse(readFileSync(file(), 'utf8'))
    write({ ...current, added: entry('added') })
    release!()
    const result = await pending
    expect(result.ok).toBe(true)
    const after = JSON.parse(readFileSync(file(), 'utf8'))
    expect(Object.keys(after).sort()).toEqual(['added', 'slow'])
    expect(after.slow.lastUpdated).toBe(result.lastUpdated)
  })

  it('a refresh does not bring back a marketplace removed while the pull was running', async () => {
    const { refreshMarketplaceOnce } = await import('./refresh')
    write({ slow: entry('slow'), other: entry('other') })
    release = undefined
    const pending = refreshMarketplaceOnce('slow')
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    write({ other: entry('other') })
    release!()
    await pending
    expect(Object.keys(JSON.parse(readFileSync(file(), 'utf8')))).toEqual(['other'])
  })
})
