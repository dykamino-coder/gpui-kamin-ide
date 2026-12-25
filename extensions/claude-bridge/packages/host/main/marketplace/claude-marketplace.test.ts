// A marketplace of Claude Code in Bridge, with real Git: it is used as it is
// there, and what the person changes about it goes into Bridge's own copy.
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
let root = '', theirs = ''
let before: Record<string, string>
const at = (...parts: string[]) => path.join(root, ...parts)
const git = (cwd: string, ...args: string[]) => execFileSync('git',
  ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const put = (file: string, value: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
}
const files = (dir: string) => Object.fromEntries((fs.readdirSync(dir, { recursive: true }) as string[]).sort()
  .filter((name) => fs.statSync(path.join(dir, name)).isFile()).map((name) => [name, fs.readFileSync(path.join(dir, name), 'latin1')]))
function publish(version: string) {
  put(at('origin/tool/.claude-plugin/plugin.json'), { name: 'tool', version })
  git(at('origin'), 'add', '-A')
  git(at('origin'), 'commit', '-qm', version)
}
const install = () => publishPlugin({ name: 'tool', marketplace: 'shop', source: path.join(theirs, 'tool') })
const versions = () => installedPluginRows()['tool@shop']!.map((row) => [row.source, row.version])

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-market-'))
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
  theirs = at('.claude/plugins/marketplaces/shop')
  fs.mkdirSync(path.dirname(theirs), { recursive: true })
  git(root, 'clone', '-q', HOST + 'origin', theirs)
  put(at('.claude/plugins/known_marketplaces.json'), { shop: { source: { source: 'git', url: HOST + 'origin' }, installLocation: theirs, lastUpdated: 'then' } })
  before = files(at('.claude'))
})
afterEach(() => {
  try {
    expect(files(at('.claude'))).toEqual(before)
  } finally {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  }
})

it('is listed with its owner and left alone by the background update', async () => {
  publish('2.0.0')
  expect(listMarketplaces()).toMatchObject([{ name: 'shop', from: 'claude', installLocation: theirs, lastUpdated: 'then' }])
  expect(await refreshAllMarketplaces()).toEqual({ ok: true, results: [] })
  expect(fs.existsSync(at('.kbridge'))).toBe(false)
})

it('downloads a plugin from a repository into its own folder', async () => {
  const source = { name: 'remote', source: { source: 'url', url: HOST + 'origin' } }
  expect((await resolvePluginSource(source, 'shop', theirs)).dir).toBe(at('.kbridge/plugins/sources/shop/remote'))
})

it('becomes a copy of its own on Update, and its plugins follow the copy', async () => {
  await install()
  publish('2.0.0')
  expect(await refreshMarketplaceOnce('shop')).toMatchObject({ ok: true, changed: true })
  expect(knownMarketplaces().shop).toMatchObject({ from: 'bridge', installLocation: at('.kbridge/plugins/marketplaces/shop') })
  expect(versions()).toEqual([['bridge', '2.0.0']])
  publish('3.0.0')
  expect((await refreshAllMarketplaces()).results).toEqual([{ name: 'shop', ok: true, changed: true }])
  expect(versions()).toEqual([['bridge', '3.0.0']])
})

it('gives its own plugins what Claude Code has pulled', async () => {
  await install()
  publish('2.0.0')
  git(theirs, 'pull', '-q')
  before = files(at('.claude'))
  expect((await refreshAllMarketplaces()).results).toEqual([{ name: 'shop', ok: true, changed: true }])
  expect(versions()).toEqual([['bridge', '2.0.0']])
  expect(knownMarketplaces().shop!.from).toBe('claude')
})

it('keeps a choice about updates and a token in its own list', async () => {
  expect(await setMarketplaceAutoUpdate('shop', false)).toEqual({ ok: true })
  expect(listMarketplaces()).toMatchObject([{ from: 'bridge', autoUpdate: false }])
  fs.rmSync(at('.kbridge'), { recursive: true })
  expect(await setMarketplaceAuth('shop', { username: 'user', token: 'synthetic' })).toEqual({ ok: true })
  expect(knownMarketplaces().shop!.source).toEqual({ source: 'git', url: 'https://user:synthetic@market.example.invalid/origin' })
  expect(JSON.stringify(listMarketplaces())).not.toContain('synthetic')
})

it('stays in use when the copy cannot be made', async () => {
  fs.renameSync(at('origin'), at('gone'))
  expect(await refreshMarketplaceOnce('shop')).toMatchObject({ ok: false, error: expect.stringContaining('git clone failed') })
  expect(await setMarketplaceAutoUpdate('shop', true)).toMatchObject({ ok: false })
  expect(knownMarketplaces().shop!.from).toBe('claude')
})
