import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { refreshAllMarketplaces } from './refresh'

// INC-2026-0042: a marketplace update in the background replaces the folder of
// an installed plugin. Its tools were started from the old path until the next
// launch, because only a manual update read the plugins again.
const sources = vi.hoisted(() => ({ update: vi.fn(), sync: vi.fn() }))
vi.mock('../lib/git-async', () => ({ runGit: () => Promise.resolve({ stdout: 'Already up to date.', stderr: '', code: 0 }) }))
vi.mock('../hooks/emit-bridge-event', () => ({ emitBridgeHookEvent: vi.fn() }))
vi.mock('../plugins/sub-clone', () => ({ updateInstalledSources: sources.update, syncPluginCacheFromSubClone: sources.sync }))

let home = ''
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'inc-0042-'))
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  const known = Object.fromEntries(['alpha', 'beta'].map(name => [name, {
    source: { source: 'git', url: 'https://example.invalid/repo.git' }, installLocation: join(home, name),
  }]))
  mkdirSync(join(home, '.kbridge', 'plugins'), { recursive: true })
  writeFileSync(join(home, '.kbridge', 'plugins', 'known_marketplaces.json'), JSON.stringify(known))
  sources.update.mockReset().mockResolvedValue([{ pluginName: 'tools', ok: true, revision: 'r2', dir: home }])
  sources.sync.mockReset()
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

it('reads the plugins again once, after every marketplace has been updated and reviewed', async () => {
  const steps: string[] = []
  sources.sync.mockImplementation((_plugin: string, marketplace: string) => {
    steps.push(`publish ${marketplace}`)
    return Promise.resolve({ ok: true, changed: true, publication: { marketplace } })
  })
  await refreshAllMarketplaces(undefined, () => { steps.push('reload'); return Promise.resolve() },
    () => { steps.push('review'); return Promise.resolve() })
  expect(steps).toEqual(['publish alpha', 'review', 'publish beta', 'review', 'reload'])
})

it('reads the plugins again when a later marketplace fails', async () => {
  sources.sync.mockResolvedValueOnce({ ok: true, changed: true, publication: {} }).mockRejectedValueOnce(new Error('disk full'))
  const reload = vi.fn(() => Promise.resolve())
  expect((await refreshAllMarketplaces(undefined, reload)).ok).toBe(false)
  expect(reload).toHaveBeenCalledTimes(1)
})

it('leaves the running tools alone when no plugin has changed', async () => {
  sources.sync.mockResolvedValue({ ok: true, changed: false })
  const reload = vi.fn(() => Promise.resolve())
  await refreshAllMarketplaces(undefined, reload)
  expect(reload).not.toHaveBeenCalled()
})
