import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Bridge's list of marketplaces is never replaced with an empty or stale copy.

let release: (() => void) | undefined
vi.mock('../lib/git-async', () => ({
  runGit: ([command]: string[]) => new Promise(resolve => {
    const done = () => resolve({ stdout: '', stderr: '', code: 0 })
    if (command === 'fetch') release = done
    else done()
  }),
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
    expect(knownMarketplaces()).toEqual({})
    await updateOwnMarketplaces(known => { known.added = entry('added') })
    const kept = readdirSync(dirname(file())).find(name => name.includes('.unreadable-'))!
    expect(readFileSync(join(dirname(file()), kept), 'utf8')).toBe('{ half written')
  })

  it('is replaced whole: no temporary file is left and a failed write keeps the previous file', async () => {
    const { updateOwnMarketplaces } = await import('./known-store')
    write({ kept: entry('kept') })
    const previous = readFileSync(file(), 'utf8')
    const fs = await import('node:fs')
    const rename = vi.spyOn(fs.default.promises, 'rename').mockImplementationOnce(() => { throw new Error('EPERM') })
    await expect(updateOwnMarketplaces(known => { delete known.kept })).rejects.toThrow(/EPERM/)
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
