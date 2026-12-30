import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PluginRegistry } from '../../plugins/registry'
import { resolveDependencyClosure } from '../../plugins/dependencies'
import { loadPluginOptions } from '../../plugins/options'
import { registerBrowseHandlers } from './handlers-browse'
import { registerContentHandlers } from './handlers-content'
import { registerOptionsHandlers } from './handlers-options'

const handlers = vi.hoisted(() => new Map<string, (...args: any[]) => any>())
vi.mock('@kaminide/host-compat', () => ({
  ipcMain: { handle: (name: string, handler: (...args: any[]) => any) => handlers.set(name, handler) },
}))

const ID = 'lint@shop'
let home: string, market: string, cache: string
const put = (file: string, value: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
}
const registry = (value: unknown) => put(path.join(home, '.kbridge/plugins/installed_plugins.json'), value)
const call = async (name: string, ...args: unknown[]) => handlers.get(name)!({ sender: { send() {} } }, ...args)

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-installed-'))
  vi.spyOn(os, 'homedir').mockReturnValue(home)
  market = path.join(home, 'market')
  cache = path.join(home, 'cache')
  put(path.join(home, '.kbridge/plugins/known_marketplaces.json'), { shop: { installLocation: market, source: { source: 'git', url: 'https://me:hush@example.test/shop.git' } } })
  put(path.join(market, '.claude-plugin/marketplace.json'), {
    name: 'shop', plugins: ['lint', 'other'].map(name => ({ name, source: './plugins/' + name })),
  })
  for (const name of ['lint', 'other']) put(path.join(market, 'plugins', name, '.claude-plugin/plugin.json'), { name })
  put(path.join(cache, '.claude-plugin/plugin.json'), {
    name: 'lint', description: 'Checks code', userConfig: { level: { type: 'string', default: 'low' } },
  })
  registerBrowseHandlers()
  registerContentHandlers()
  registerOptionsHandlers(async () => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  handlers.clear()
  fs.rmSync(home, { recursive: true, force: true })
})

const state = (rows: any[]) => rows.map(row => [row.name, row.isInstalled, row.isCached])

it('offers installation from a description even when the imported folder is offline', async () => {
  const snapshot = path.join(home, '.kbridge/plugins/marketplaces/shop')
  put(path.join(home, '.kbridge/plugins/known_marketplaces.json'), {
    shop: { installLocation: snapshot, catalogOrigin: market + '-gone', source: { source: 'github', repo: 'demo/shop' } },
  })
  put(path.join(snapshot, '.claude-plugin/marketplace.json'), {
    plugins: [{ name: 'other', description: 'An example', source: './plugins/other' }],
  })
  const [row] = await call('plugins:browse-marketplace', 'shop')
  expect(row).toMatchObject({ name: 'other', description: 'An example', isDownloaded: false, pluginPath: '' })
  expect(row.cloneFailed).toBeFalsy()
})

it('lists references only and resolves the declared icon and skill art through the shared host', async () => {
  registry({ version: 2, plugins: { [ID]: [{ installPath: cache, version: '1' }] } })
  put(path.join(cache, '.claude-plugin/plugin.json'), { name: 'lint', icon: './art/brand.svg' })
  put(path.join(cache, 'skills/run/SKILL.md'), 'Run this')
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="8" height="8"/></svg>'
  put(path.join(cache, 'art/brand.svg'), svg)
  const [row] = await call('plugins:list-installed')
  expect(JSON.stringify(row)).not.toContain('base64')
  expect(await call('plugins:catalog-icon', row.iconKey)).toMatch(/^data:image\/svg\+xml;/)
  const preview = await call('plugins:get-contents', cache)
  expect(preview.iconKey).toBe(row.iconKey)
  expect(await call('plugins:catalog-icon', preview.skills[0].iconKey)).toBeNull()
  put(path.join(cache, 'skills/run/icon.svg'), svg)
  const again = await call('plugins:get-contents', cache)
  expect(await call('plugins:catalog-icon', again.skills[0].iconKey)).toMatch(/^data:image/)
})

it('shows an installed plugin in every list', async () => {
  registry({ version: 2, plugins: { [ID]: [{ installPath: cache, version: '1.2.0' }] } })
  expect(await call('plugins:list-installed')).toMatchObject([
    { name: 'lint', marketplace: 'shop', version: '1.2.0', description: 'Checks code', isCached: true, enabled: true, installPath: cache, marketplaceAddress: 'https://example.test/shop.git' },
  ])
  const listed = await call('plugins:browse-marketplace', 'shop')
  expect(listed.map((row: any) => row.installPath)).toEqual([cache, undefined])
  const expected = [['lint', true, true], ['other', false, false]]
  expect(state(await call('plugins:browse-marketplace', 'shop'))).toEqual(expected)
  expect(state(await call('plugins:browse-nested-marketplace', market))).toEqual(expected)
  expect(await call('plugins:get-options-schema', ID)).toMatchObject({ schema: { level: { default: 'low' } } })
  expect(loadPluginOptions(ID)).toEqual({ level: 'low' })
})

it('gives the page text for what a plugin or a marketplace names with something else', async () => {
  const odd = { version: 1.5, description: { en: 'Checks code' }, author: { name: ['Ann'] } }
  registry({ version: 2, plugins: { [ID]: [{ installPath: cache, version: '1.2.0' }] } })
  put(path.join(cache, '.claude-plugin/plugin.json'), { name: 'lint', ...odd })
  put(path.join(market, '.claude-plugin/marketplace.json'), { name: 'shop', plugins: [{ name: 'lint', source: './plugins/lint', ...odd }] })
  const shown = { name: 'lint', version: '1.5', description: '', author: '' }
  expect((await call('plugins:list-installed'))[0]).toMatchObject({ version: '1.2.0', description: '' })
  expect(await call('plugins:browse-marketplace', 'shop')).toMatchObject([shown])
  expect(await call('plugins:browse-nested-marketplace', market)).toMatchObject([shown])
  // A marketplace without a list of its plugins: each manifest speaks for itself.
  put(path.join(market, '.claude-plugin/marketplace.json'), { name: 'shop', plugins: [] })
  fs.rmSync(path.join(market, 'plugins/other'), { recursive: true })
  put(path.join(market, 'plugins/lint/.claude-plugin/plugin.json'), { ...odd, name: 7 })
  expect(await call('plugins:browse-marketplace', 'shop')).toMatchObject([{ ...shown, name: '7' }])
})

describe.each([
  ['missing', undefined],
  ['malformed', '{"version": 2,'],
  ['of an older version', { version: 1, plugins: { [ID]: { installPath: 'x' } } }],
])('with a registry that is %s', (_, value) => {
  it('lists nothing as installed', async () => {
    if (value) registry(value)
    // A file that cannot be read is no empty list: the page says why.
    if (_ === 'malformed') await expect(call('plugins:list-installed')).rejects.toThrow('installed_plugins.json could not be read')
    else expect(await call('plugins:list-installed')).toEqual([])
    const expected = [['lint', false, false], ['other', false, false]]
    expect(state(await call('plugins:browse-marketplace', 'shop'))).toEqual(expected)
    expect(state(await call('plugins:browse-nested-marketplace', market))).toEqual(expected)
    expect(await call('plugins:get-options-schema', ID)).toEqual({ schema: {}, values: {}, sensitiveKeys: [] })
    expect(loadPluginOptions(ID)).toEqual({})
  })
})

it.each([
  ['plugins:browse-marketplace', 'shop'],
  ['plugins:list-installed', undefined],
])('%s lets other work run between plugins and reads the marketplace file once', async (channel, argument) => {
  const names = Array.from({ length: 5 }, (_, index) => `p${index}`)
  const market = path.join(home, '.kbridge/plugins/marketplaces/shop')
  const file = path.join(market, '.claude-plugin/marketplace.json')
  put(path.join(home, '.kbridge/plugins/known_marketplaces.json'), { shop: { installLocation: market, source: { source: 'git', url: 'https://me:hush@example.test/shop.git' } } })
  put(file, { name: 'shop', plugins: names.map(name => ({ name, source: './plugins/' + name, lspServers: { ts: {} } })) })
  for (const name of names) put(path.join(market, 'plugins', name, '.claude-plugin/plugin.json'), { name })
  registry({ version: 2, plugins: Object.fromEntries(names.map(name =>
    [`${name}@shop`, [{ installPath: path.join(market, 'plugins', name) }]])) })
  const read = vi.spyOn(fs, 'readFileSync')
  let done = false, turns = 0
  const count = () => { if (!done) { turns++; setImmediate(count) } }
  setImmediate(count)
  const rows = await call(channel, argument)
  done = true
  expect(rows.map((row: any) => [row.name, row.counts.lspServers])).toEqual(names.map(name => [name, 1]))
  expect(read.mock.calls.filter(([name]) => name === file)).toHaveLength(1)
  expect(turns).toBeGreaterThanOrEqual(channel.includes('browse') ? 1 : names.length)
})

it('uses the same switch, options and dependencies everywhere without reading credentials', async () => {
  registry({ version: 2, plugins: { [ID]: [{ installPath: cache }] } })
  put(path.join(cache, 'plugin.json'), { dependencies: ['absent'] })
  put(path.join(cache, '.claude-plugin/plugin.json'), { dependencies: ['absent'], userConfig: { secret: { sensitive: true } } })
  put(path.join(home, '.kbridge/settings.json'), { enabledPlugins: { [ID]: false } })
  const read = vi.spyOn(fs, 'readFileSync')
  const state = { enabled: false, hasOptions: true, dependencies: [{ installed: false, enabled: false, name: 'absent' }] }
  for (const [channel, arg] of [['list-installed', ''], ['browse-marketplace', 'shop'], ['browse-nested-marketplace', market]]) {
    const [row] = await call('plugins:' + channel, arg)
    expect(row).toMatchObject(state)
  }
  expect(read.mock.calls.some(([file]) => String(file).endsWith('credentials.json'))).toBe(false)
})

it('keeps artwork in the authorized checkout even when a catalogue points out through a parent link', async () => {
  put(path.join(cache, 'plugin/icon.svg'), '<svg/>')
  fs.symlinkSync(cache, path.join(market, 'through'), 'junction')
  put(path.join(market, '.claude-plugin/marketplace.json'), { name: 'shop', plugins: [
    { name: 'absolute', source: { source: 'directory', path: path.join(cache, 'plugin') } },
    { name: 'ancestor', source: './through/plugin' }, { name: '../../cache/plugin' },
  ] })
  for (const [channel, arg] of [['browse-marketplace', 'shop'], ['browse-nested-marketplace', market]]) {
    const rows = await call('plugins:' + channel, arg)
    expect(rows).toHaveLength(3)
    expect(rows.every((r: any) => !r.iconKey)).toBe(true)
  }
  expect(await call('plugins:browse-nested-marketplace', cache)).toEqual([])
})

it('checks the exact marketplace, files and range used by Enable', async () => {
  const dep = path.join(home, 'dep')
  const parent = { [ID]: [{ installPath: cache }], 'dep@shop': [{ installPath: market, version: '2.1.0' }] }
  put(path.join(cache, '.claude-plugin/plugin.json'), {
    name: 'lint', dependencies: [{ name: 'dep', marketplace: 'partner', version: '^2.0.0' }],
  })
  async function show(version?: string) {
    const extra = version ? { 'dep@partner': [{ installPath: dep, version }] } : {}
    registry({ version: 2, plugins: { ...parent, ...extra } })
    const rows = await call('plugins:list-installed')
    return rows.find((row: { name: string }) => row.name === 'lint').dependencies[0]
  }
  const enable = () => resolveDependencyClosure(new PluginRegistry(), ID)
  expect(await show()).toMatchObject({ installed: false, requested: 'dep@partner ^2.0.0' })
  expect(enable).toThrow('Missing dependency dep@partner')
  expect(await show('2.1.0')).toMatchObject({ installed: false, issue: expect.stringContaining('missing files') })
  expect(enable).toThrow('Missing dependency dep@partner')
  fs.mkdirSync(dep)
  const mismatch = await show('1.0.0')
  expect(mismatch.issue).toContain('does not satisfy ^2.0.0')
  expect(enable).toThrow(mismatch.issue)
  expect(await show('2.1.0')).toMatchObject({ installed: true, enabled: true, issue: undefined })
  expect(enable()).toEqual(['dep@partner'])
})
