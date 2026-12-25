import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Bridge's list of marketplaces is never replaced with an empty or stale copy,
// and the one of Claude Code is never written.

let release: (() => void) | undefined
vi.mock('../lib/git-async', () => ({
  runGit: () => new Promise(resolve => { release = () => resolve({ stdout: 'Updating 1..2', stderr: '', code: 0 }) }),
}))
vi.mock('../plugins/sub-clone', () => ({ updateInstalledSources: async () => [], syncPluginCacheFromSubClone: () => ({ ok: true }) }))

let home = ''
let before: { HOME?: string; USERPROFILE?: string } = {}
const file = (folder = '.kbridge') => join(home, folder, 'plugins', 'known_marketplaces.json')
const write = (data: unknown, folder?: string) => {
  mkdirSync(dirname(file(folder)), { recursive: true })
  writeFileSync(file(folder), typeof data === 'string' ? data : JSON.stringify(data))
}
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
  it('keeps an unreadable list aside, never as an empty one that the next write would save', async () => {
    const { knownMarketplaces, updateOwnMarketplaces } = await import('./known-store')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(knownMarketplaces()).toEqual({})
    write('{ half written')
    write({ theirs: entry('theirs') }, '.claude')
    expect(Object.keys(knownMarketplaces())).toEqual(['theirs'])
    updateOwnMarketplaces(known => { known.added = entry('added') })
    const kept = readdirSync(dirname(file())).find(name => name.includes('.unreadable-'))!
    expect(readFileSync(join(dirname(file()), kept), 'utf8')).toBe('{ half written')
  })

  it('shows the marketplaces of Claude Code, and its own where both have one', async () => {
    const { knownMarketplaces } = await import('./known-store')
    write({ shared: entry('theirs'), theirs: entry('theirs') }, '.claude')
    write({ shared: entry('ours') })
    const known = knownMarketplaces()
    expect(Object.entries(known).map(([name, { from }]) => [name, from])).toEqual([['shared', 'bridge'], ['theirs', 'claude']])
    expect(known.shared!.installLocation).toBe(join(home, 'checkouts', 'ours'))
    write('{ half written', '.claude')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(Object.keys(knownMarketplaces())).toEqual(['shared'])
    expect(readFileSync(file('.claude'), 'utf8')).toBe('{ half written')
  })

  it('is replaced whole: no temporary file is left and a failed write keeps the previous file', async () => {
    const { updateOwnMarketplaces } = await import('./known-store')
    write({ kept: entry('kept') })
    const previous = readFileSync(file(), 'utf8')
    const fs = await import('node:fs')
    const rename = vi.spyOn(fs.default, 'renameSync').mockImplementationOnce(() => { throw new Error('EPERM') })
    expect(() => updateOwnMarketplaces(known => { delete known.kept })).toThrow(/EPERM/)
    rename.mockRestore()
    expect(readFileSync(file(), 'utf8')).toBe(previous)
    expect(readdirSync(dirname(file())).filter(name => name !== 'known_marketplaces.json')).toEqual([])
  })

  it('a refresh keeps what another writer changed while the pull was running', async () => {
    const { refreshMarketplaceOnce } = await import('./refresh')
    write({ slow: entry('slow') })
    const pending = refreshMarketplaceOnce('slow')
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    // Another window adds a marketplace during the pull.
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
