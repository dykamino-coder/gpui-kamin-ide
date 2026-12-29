// A marketplace from a repository and its plugins, with real Git.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { publishPlugin } from '../plugins/publish'
import { resolvePluginSource } from '../plugins/source'
import { installedPluginRows } from '../plugins/installed'
import { setMarketplaceAuth } from './auth'
import { setMarketplaceAutoUpdate } from './autoupdate'
import { knownMarketplaces } from './known-store'
import { listMarketplaces } from './list'
import { refreshAllMarketplaces, refreshMarketplaceOnce } from './refresh'

vi.mock('../hooks/emit-bridge-event', () => ({ emitBridgeHookEvent: vi.fn() }))
// Real Git processes: their duration is the machine's load.
vi.setConfig({ testTimeout: 60_000 })

const HOST = 'https://market.example.invalid/'
let root = '', checkout = ''
const at = (...parts: string[]) => path.join(root, ...parts)
const git = (cwd: string, ...args: string[]) => execFileSync('git',
  ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const put = (file: string, value: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
}
function publish(version: string) {
  put(at('origin/tool/.claude-plugin/plugin.json'), { name: 'tool', version })
  git(at('origin'), 'add', '-A')
  git(at('origin'), 'commit', '-qm', version)
}
const install = () => publishPlugin({ name: 'tool', marketplace: 'shop', source: path.join(checkout, 'tool') })
const versions = () => installedPluginRows()['tool@shop']!.map(({ version }) => version)

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'market-git-'))
  vi.spyOn(os, 'homedir').mockReturnValue(root)
  put(at('gitconfig'), '[core]\n\tautocrlf = false\n')
  vi.stubEnv('GIT_CONFIG_GLOBAL', at('gitconfig'))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  vi.stubEnv('GIT_CONFIG_COUNT', '2')
  vi.stubEnv('GIT_CONFIG_KEY_0', `url.${pathToFileURL(root).href}/.insteadOf`)
  vi.stubEnv('GIT_CONFIG_VALUE_0', HOST)
  vi.stubEnv('GIT_CONFIG_KEY_1', `url.${pathToFileURL(root).href}/.insteadOf`)
  vi.stubEnv('GIT_CONFIG_VALUE_1', 'https://user:synthetic@market.example.invalid/')
  fs.mkdirSync(at('origin'))
  git(at('origin'), 'init', '-q', '-b', 'main')
  put(at('origin/.claude-plugin/marketplace.json'), { name: 'shop', plugins: [
    { name: 'tool', source: './tool' }, { name: 'remote', source: { source: 'url', url: HOST + 'origin' } }] })
  publish('1.0.0')
  checkout = at('.kbridge/plugins/marketplaces/shop')
  fs.mkdirSync(path.dirname(checkout), { recursive: true })
  git(root, 'clone', '-q', '--depth=1', HOST + 'origin', checkout)
  put(at('.kbridge/plugins/known_marketplaces.json'), { shop: { source: { source: 'git', url: HOST + 'origin' }, installLocation: checkout, lastUpdated: 'then' } })
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
})

it('downloads a plugin from a repository into its own folder', async () => {
  const source = { name: 'remote', source: { source: 'url', url: HOST + 'origin' } }
  expect((await resolvePluginSource(source, 'shop', checkout)).dir).toBe(at('.kbridge/plugins/sources/shop/remote'))
})

it('brings a new version to the installed plugin, by the click of a person and in the background', async () => {
  await install()
  publish('2.0.0')
  expect(await refreshMarketplaceOnce('shop')).toMatchObject({ ok: true, changed: true })
  expect(versions()).toEqual(['2.0.0'])
  publish('3.0.0')
  expect((await refreshAllMarketplaces()).results).toEqual([{ name: 'shop', ok: true, changed: true }])
  expect(versions()).toEqual(['3.0.0'])
})

it.each([false, true])('follows an author who replaced the history (after a failed update: %s)', async (failedBefore) => {
  await install()
  put(at('origin/tool/.claude-plugin/plugin.json'), { name: 'tool', version: '2.0.0' })
  git(at('origin'), 'commit', '-qa', '--amend', '-m', 'again')
  if (failedBefore) expect(() => git(checkout, 'pull', '--ff-only')).toThrow()
  expect(await refreshMarketplaceOnce('shop')).toMatchObject({ ok: true, changed: true })
  expect(versions()).toEqual(['2.0.0'])
  expect(await refreshMarketplaceOnce('shop')).toMatchObject({ ok: true, changed: false })
})

it('keeps work of the person in a checkout the author replaced', async () => {
  fs.writeFileSync(path.join(checkout, 'own.txt'), 'own')
  git(checkout, 'add', '-A')
  git(checkout, 'commit', '-qm', 'own')
  const own = git(checkout, 'rev-parse', 'HEAD')
  put(at('origin/tool/.claude-plugin/plugin.json'), { name: 'tool', version: '2.0.0' })
  git(at('origin'), 'commit', '-qa', '--amend', '-m', 'again')
  expect(await refreshMarketplaceOnce('shop')).toMatchObject({ ok: false, error: expect.stringContaining('Hint: ') })
  expect(git(checkout, 'rev-parse', 'HEAD')).toBe(own)
})

it('is left alone by the background update once the person says so', async () => {
  expect(await setMarketplaceAutoUpdate('shop', false)).toEqual({ ok: true })
  expect(await setMarketplaceAutoUpdate('other', false)).toEqual({ ok: false, error: 'marketplace not found' })
  expect(listMarketplaces()).toMatchObject([{ name: 'shop', autoUpdate: false }])
  expect(await refreshAllMarketplaces()).toEqual({ ok: true, results: [] })
})

it('keeps a token in its list and in the checkout, and does not show it', async () => {
  expect(await setMarketplaceAuth('shop', { username: 'user', token: 'synthetic' })).toEqual({ ok: true })
  const url = 'https://user:synthetic@market.example.invalid/origin'
  expect(knownMarketplaces().shop!.source).toEqual({ source: 'git', url })
  expect(git(checkout, 'config', 'remote.origin.url')).toBe(url)
  expect(JSON.stringify(listMarketplaces())).not.toContain('synthetic')
})

it('says why an update failed and keeps the version in use', async () => {
  await install()
  fs.renameSync(at('origin'), at('gone'))
  expect(await refreshMarketplaceOnce('shop')).toMatchObject({ ok: false, error: expect.stringContaining('git pull failed') })
  expect(versions()).toEqual(['1.0.0'])
})
