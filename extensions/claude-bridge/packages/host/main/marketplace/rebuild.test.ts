import fs from 'node:fs'
import { flushStateWrites } from '../../state-writer'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = vi.hoisted(() => new Map<string, (...args: any[]) => Promise<any>>())
const notices = vi.hoisted(() => ({ showWarningMessage: vi.fn(async (_text: string) => undefined) }))
vi.mock('../../human-window', () => ({ humanWindow: notices }))
vi.mock('../lib/git-async', () => ({ runGit: vi.fn(async () => { throw new Error('offline') }) }))
vi.mock('@kaminide/host-compat', () => ({
  ipcMain: { handle: (name: string, handler: (...args: any[]) => Promise<any>) => handlers.set(name, handler) },
  BrowserWindow: { getAllWindows: () => [] },
}))
vi.mock('../hooks/emit-bridge-event', () => ({ emitBridgeHookEvent: vi.fn() }))

import { runGit } from '../lib/git-async'
import { registerInstallHandlers } from '../ipc/plugins/handlers-install'
import { registerSourceHandlers } from '../ipc/plugins/handlers-source'
import { takeListed as takeFromSource, testHome } from '../sources/home.test-support'
import { listSource } from '../sources/transfer'
import { setMarketplaceAuth } from './auth'
import { knownMarketplaces } from './known-store'
import { listMarketplaces } from './list'
import { refreshMarketplaceOnce } from './refresh'

const { at, put, json, text } = testHome()
const call = (name: string, ...args: unknown[]) => handlers.get(`plugins:${name}`)!({}, ...args)
const LIST = 'plugins/known_marketplaces.json'

/** Two downloads, and a folder of the person's; plugins of all three, one needs another. */
function prepare(home: '.kbridge' | '.claude', list: 'whole' | 'half' | 'empty' | 'null' | 'missing', { folder = true } = {}): void {
  const checkout = (name: string, url: string) => {
    put(`${home}/plugins/marketplaces/${name}/.git/config`, `[core]\n\tbare = false\n[remote "origin"]\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n\turl = ${url}\n[remote "other"]\n\turl = https://other.test/x.git\n`)
    return { source: { source: 'git', url }, installLocation: at(`${home}/plugins/marketplaces/${name}`), lastUpdated: '2026-01-01' }
  }
  const known = { shop: checkout('shop', 'https://me:hush@example.test/shop.git'), team: checkout('team', 'https://github.com/owner/team.git'),
    ...(folder ? { mine: { source: { source: 'directory', path: at('mine') }, installLocation: at('mine'), lastUpdated: '2026-01-01' } } : {}) }
  put(`${home}/plugins/marketplaces/.bridge-clone-1/.git/config`, '[remote "origin"]\n\turl = https://example.test/unfinished.git\n')
  put(`${home}/plugins/marketplaces/shop/.claude-plugin/marketplace.json`, { name: 'shop', plugins: [{ name: 'lint', source: './lint' }, { name: 'base', source: './gone' }] })
  put(`${home}/plugins/marketplaces/shop/lint/.claude-plugin/plugin.json`, { name: 'lint' })
  const ids = ['lint@shop', 'base@shop', ...(folder ? ['own@mine'] : [])]
  for (const id of ids) put(`${home}/plugins/cache/${id}/.claude-plugin/plugin.json`, { name: id.split('@')[0], version: '1.0.0', ...(id === 'lint@shop' ? { dependencies: ['base'] } : {}) })
  put(`${home}/plugins/installed_plugins.json`, { version: 2, plugins: Object.fromEntries(ids.map(id => [id, [{ installPath: at(`${home}/plugins/cache/${id}`), version: '1.0.0' }]])) })
  const whole = JSON.stringify(known)
  const content = { whole, half: whole.slice(0, whole.length / 2), empty: '', null: 'null', missing: undefined }[list]
  if (content !== undefined) put(`${home}/${LIST}`, content)
}

const aside = () => fs.readdirSync(at('.kbridge/plugins')).filter(name => name.includes('.unreadable-'))

beforeEach(() => {
  registerInstallHandlers(async () => {})
  registerSourceHandlers()
  notices.showWarningMessage.mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => handlers.clear())

describe.each(['whole', 'half', 'empty', 'null', 'missing'] as const)('with a list that is %s', list => {
  it('turns off, uninstalls and finds an installed plugin, and still guards what another one needs', async () => {
    prepare('.kbridge', list)
    expect(await call('set-enabled', 'base@shop', false)).toEqual({ ok: false, error: 'Required by enabled plugin(s): lint@shop' })
    await expect(call('uninstall', 'base', 'shop')).rejects.toThrow('required by enabled plugin(s): lint@shop')
    expect(await call('get-source-path', 'base', 'shop')).toBe(at('.kbridge/plugins/cache/base@shop'))
    expect(await call('set-enabled', 'lint@shop', false)).toMatchObject({ ok: true })
    expect(await call('set-enabled', 'lint@shop', true)).toMatchObject({ ok: true })
    await call('uninstall', 'lint', 'shop')
    await call('uninstall', 'base', 'shop')
    expect(Object.keys(json('.kbridge/plugins/installed_plugins.json').plugins)).toEqual(['own@mine'])
  })
})

it.each(['half', 'empty', 'null'] as const)('makes a list that is %s again from the downloads and keeps the old one', async list => {
  prepare('.kbridge', list)
  const before = text(`.kbridge/${LIST}`)
  const [shop, team] = ['shop', 'team'].map(name => at(`.kbridge/plugins/marketplaces/${name}`))
  expect(knownMarketplaces()).toEqual({
    shop: { source: { source: 'git', url: 'https://me:hush@example.test/shop.git' }, installLocation: shop, lastUpdated: expect.any(String) },
    team: { source: { source: 'github', repo: 'owner/team' }, installLocation: team, lastUpdated: expect.any(String) },
  })
  await flushStateWrites()
  expect(json(`.kbridge/${LIST}`)).toEqual(knownMarketplaces())
  expect(aside().map(name => text(`.kbridge/plugins/${name}`))).toEqual([before])
  await vi.waitFor(() => expect(notices.showWarningMessage).toHaveBeenCalledOnce())
  expect(notices.showWarningMessage.mock.calls[0]![0]).toBe('Bridge could not read known_marketplaces.json and made it again. '
    + 'Plugins you installed come from marketplaces that were not found: mine. Add them again to update these plugins. The old file is kept beside it.')
})

it('keeps an address with a token as Bridge itself keeps it, and shows the token nowhere', async () => {
  prepare('.kbridge', 'whole')
  await setMarketplaceAuth('team', { username: 'me', token: 'hush/2' })
  const own = knownMarketplaces().team!.source
  expect(own).toEqual({ source: 'git', url: 'https://me:hush%2F2@github.com/owner/team.git' })
  // What `git remote set-url` leaves in the download.
  put('.kbridge/plugins/marketplaces/team/.git/config', `[remote "origin"]\n\turl = ${vi.mocked(runGit).mock.lastCall![0].at(-1)}\n`)
  put(`.kbridge/${LIST}`, '{')

  expect(knownMarketplaces().team!.source).toEqual(own)
  await flushStateWrites()
  if (process.platform !== 'win32') expect(fs.statSync(at(`.kbridge/${LIST}`)).mode & 0o777).toBe(0o600)
  await vi.waitFor(() => expect(notices.showWarningMessage).toHaveBeenCalledOnce())
  const page = listMarketplaces()
  expect(page.map(({ source, address }) => [source.url, address])).toContainEqual(
    ['https://me:***@github.com/owner/team.git', 'https://github.com/owner/team.git'])
  const refreshed = await refreshMarketplaceOnce('team').catch(String)
  const shown = [page, refreshed, notices.showWarningMessage.mock.calls, vi.mocked(console.error).mock.calls]
  expect(JSON.stringify(shown)).not.toContain('hush')
})

it('writes nothing over a damaged list when there are no downloads to make it from', () => {
  put(`.kbridge/${LIST}`, '')
  expect(knownMarketplaces()).toEqual({})
  expect([text(`.kbridge/${LIST}`), aside()]).toEqual(['', []])
})

it('leaves a list that is only locked for now as it is', () => {
  prepare('.kbridge', 'whole')
  const read = fs.readFileSync
  const locked = vi.spyOn(fs, 'readFileSync').mockImplementation(((file: string, options: any) => {
    if (String(file).endsWith('known_marketplaces.json')) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
    return read(file, options)
  }) as never)
  expect(knownMarketplaces()).toEqual({})
  locked.mockRestore()
  expect(Object.keys(knownMarketplaces())).toEqual(['shop', 'team', 'mine'])
  expect(aside()).toEqual([])
})

it.each(['half', 'empty'] as const)('brings the marketplaces of Claude Code when its list is %s, and changes nothing there', async list => {
  prepare('.claude', list, { folder: false })
  const before = text(`.claude/${LIST}`)
  const { items, unreadable } = await listSource('claude')
  expect(unreadable).toEqual([])
  expect(items.filter(({ kind }) => kind === 'marketplace').map(({ name, description }) => [name, description]))
    .toEqual([['shop', 'https://me:***@example.test/shop.git'], ['team', 'owner/team']])
  expect((await takeFromSource('claude', ['marketplace/shop', 'plugin/lint@shop'])).failed).toEqual([])
  expect(json(`.kbridge/${LIST}`).shop.installLocation).toBe(at('.kbridge/plugins/marketplaces/shop'))
  expect(text(`.claude/${LIST}`)).toBe(before)
  expect(fs.readdirSync(path.join(at('.claude'), 'plugins')).sort()).toEqual(['cache', 'installed_plugins.json', 'known_marketplaces.json', 'marketplaces'])
})

it('names a marketplace of Claude Code that cannot be found again', async () => {
  prepare('.claude', 'half')
  expect((await listSource('claude')).unreadable).toEqual([
    { file: at(`.claude/${LIST}`), error: 'The list is damaged, and these marketplaces were not found: mine' }])
})
