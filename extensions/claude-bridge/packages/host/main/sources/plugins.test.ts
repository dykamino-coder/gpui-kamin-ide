import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { listEnabledInstalledPlugins } from '../plugins/enabled'
import { loadPluginOptions } from '../plugins/options'
import { takeListed as takeFromSource, testHome } from './home.test-support'
import { listSource } from './transfer'

const { at, put, json, text, states } = testHome()
const cache = (id: string, version: string) => {
  const [name, market] = id.split('@')
  return `.claude/plugins/cache/${market}/${name}/${version}`
}
function installed(plugins: Record<string, string>, manifests: Record<string, object> = {}): void {
  for (const [id, version] of Object.entries(plugins))
    put(`${cache(id, version)}/.claude-plugin/plugin.json`, { name: id.split('@')[0], version, ...manifests[id] })
  put('.claude/plugins/installed_plugins.json', { version: 2, plugins: Object.fromEntries(Object.entries(plugins)
    .map(([id, version]) => [id, [{ scope: 'user', installPath: at(cache(id, version)), version, gitCommitSha: 'abc' }]])) })
}
const market = () => {
  put('.claude/plugins/marketplaces/shop/.claude-plugin/marketplace.json', { name: 'shop', plugins: [{ name: 'lint' }, { name: 'base' }] })
  put('.claude/plugins/marketplaces/shop/.git/HEAD', 'ref: refs/heads/main')
  put('.claude/plugins/known_marketplaces.json', { shop: { source: { source: 'git', url: 'https://me:hush@example.test/shop.git' },
    installLocation: at('.claude/plugins/marketplaces/shop'), lastUpdated: '2026-01-01' } })
}

it('lists plugins with what they do not work without, and hides the password of a marketplace', async () => {
  market()
  installed({ 'lint@shop': '1.2.0', 'base@shop': '1.0.0' }, { 'lint@shop': { description: 'Checks the text', dependencies: ['base', 'absent'], hooks: { Stop: [{ hooks: [] }] } } })
  put('.claude/settings.json', { enabledPlugins: { 'base@shop': false } })
  const { items } = await listSource('claude')
  expect(items).toEqual([
    { kind: 'marketplace', key: 'marketplace/shop', name: 'shop', state: 'new', description: 'https://me:***@example.test/shop.git' },
    { kind: 'plugin', key: 'plugin/lint@shop', name: 'lint', state: 'new', off: undefined, description: 'shop · 1.2.0 · Checks the text', needs: ['marketplace/shop', 'plugin/base@shop'], hooks: ['Stop'] },
    { kind: 'plugin', key: 'plugin/base@shop', name: 'base', state: 'new', off: true, description: 'shop · 1.0.0', needs: ['marketplace/shop'] },
  ])
})

it('brings a plugin with its marketplace, switch, options, secrets and data', async () => {
  market()
  installed({ 'lint@shop': '1.2.0', 'base@shop': '1.0.0' })
  put('.claude/settings.json', { enabledPlugins: { 'lint@shop': true, 'base@shop': false }, pluginConfigs: { 'lint@shop': { options: { level: 'high' } }, 'base@shop': { options: { x: 1 } } } })
  put('.claude/.credentials.json', { claudeAiOauth: { accessToken: 'account' }, pluginSecrets: { 'lint@shop': { key: 'hush' } } })
  put('.claude/plugins/data/lint-shop/state.json', '{"seen":1}')
  expect((await takeFromSource('claude', ['marketplace/shop', 'plugin/lint@shop'])).failed).toEqual([])
  const own = at('.kbridge/plugins/cache/shop/lint/1.2.0')
  expect(json('.kbridge/plugins/installed_plugins.json')).toEqual({ version: 2, plugins: { 'lint@shop': [{ scope: 'user', installPath: own, version: '1.2.0', gitCommitSha: 'abc' }] } })
  expect(json('.kbridge/settings.json')).toEqual({ pluginConfigs: { 'lint@shop': { options: { level: 'high' } } }, enabledPlugins: { 'lint@shop': true } })
  expect(json('.kbridge/credentials.json')).toEqual({ sourcesSalt: expect.any(String), pluginSecrets: { 'lint@shop': { key: 'hush' } } })
  expect(text('.kbridge/plugins/data/lint-shop/state.json')).toBe('{"seen":1}')
  expect(json('.kbridge/plugins/known_marketplaces.json').shop.installLocation).toBe(at('.kbridge/plugins/marketplaces/shop'))
  expect(fs.existsSync(at('.kbridge/plugins/marketplaces/shop/.git'))).toBe(false)
  expect(json('.kbridge/plugins/marketplaces/shop/.claude-plugin/marketplace.json').plugins).toHaveLength(2)
  fs.renameSync(at('.claude/plugins/marketplaces/shop'), at('offline'))
  expect(loadPluginOptions('lint@shop')).toEqual({ level: 'high', key: 'hush' })
  expect((await listEnabledInstalledPlugins()).map(({ key, installPath }) => [key, installPath])).toEqual([['lint@shop', own]])
  expect(await states()).toEqual({ 'marketplace shop': 'same', 'plugin lint': 'same', 'plugin base': 'new' })
})

it('includes dependencies and hooks declared only by the original marketplace', async () => {
  market()
  installed({ 'lint@shop': '1.0.0', 'base@shop': '1.0.0' })
  put('.claude/plugins/marketplaces/shop/.claude-plugin/marketplace.json', { plugins: [
    { name: 'lint', dependencies: ['base'], hooks: { Stop: [{ hooks: [] }] } },
  ] })
  const { items } = await listSource('claude')
  expect(items.find(item => item.key === 'plugin/lint@shop')).toMatchObject({
    needs: ['marketplace/shop', 'plugin/base@shop'], hooks: ['Stop'],
  })
})

it('brings a new version beside the used one and keeps the options and the switch of Bridge', async () => {
  installed({ 'lint@shop': '1.0.0' })
  put('.claude/settings.json', { pluginConfigs: { 'lint@shop': { options: { level: 'low' } } } })
  await takeFromSource('claude', ['plugin/lint@shop'])
  put('.kbridge/settings.json', { enabledPlugins: { 'lint@shop': false }, pluginConfigs: { 'lint@shop': { options: { level: 'mine' } } } })
  installed({ 'lint@shop': '2.0.0' })
  expect(await states()).toEqual({ 'plugin lint': 'changed' })
  await takeFromSource('claude', ['plugin/lint@shop'])
  expect(json('.kbridge/plugins/installed_plugins.json').plugins['lint@shop'][0].version).toBe('2.0.0')
  expect(fs.readdirSync(at('.kbridge/plugins/cache/shop/lint')).sort()).toEqual(['1.0.0', '2.0.0'])
  expect(json('.kbridge/settings.json')).toEqual({ enabledPlugins: { 'lint@shop': false }, pluginConfigs: { 'lint@shop': { options: { level: 'mine' } } } })
  put('.kbridge/plugins/installed_plugins.json', { version: 2, plugins: {} })
  expect(await states()).toEqual({ 'plugin lint': 'removed' })
})

it('keeps the place of a plugin and a marketplace that lie outside of Claude Code', async () => {
  put('dev/lint/.claude-plugin/plugin.json', { name: 'lint' })
  put('.claude/plugins/known_marketplaces.json', { dev: { source: { source: 'directory', path: at('dev') }, installLocation: at('dev') } })
  put('.claude/plugins/installed_plugins.json', { version: 2, plugins: { 'lint@dev': [{ installPath: at('dev/lint') }] } })
  await takeFromSource('claude', ['marketplace/dev', 'plugin/lint@dev'])
  expect(json('.kbridge/plugins/installed_plugins.json').plugins['lint@dev']).toEqual([{ installPath: at('dev/lint') }])
  expect(json('.kbridge/plugins/known_marketplaces.json').dev.installLocation).toBe(at('dev'))
  expect(fs.existsSync(at('.kbridge/plugins/cache'))).toBe(false)
})

it('does not take a marketplace by the name of plugins without one, and brings the rest', async () => {
  market()
  const file = '.claude/plugins/known_marketplaces.json'
  const others = json(file)
  put(file, { local: { source: { source: 'directory', path: at('dev') }, installLocation: at('dev') }, ...others })
  expect(await takeFromSource('claude', ['marketplace/local', 'marketplace/shop'])).toEqual({ brought: ['marketplace/shop'], failed: [
    { key: 'marketplace/local', name: 'local', error: 'The name "local" stands for plugins of no marketplace. Give this one another name.' }] })
  expect(Object.keys(json('.kbridge/plugins/known_marketplaces.json'))).toEqual(['shop'])
  // One that Bridge has from before can still be renewed.
  put('.kbridge/plugins/known_marketplaces.json', { local: { source: { source: 'directory', path: at('old') }, installLocation: at('old') } })
  expect((await takeFromSource('claude', ['marketplace/local'])).failed).toEqual([])
  expect(json('.kbridge/plugins/known_marketplaces.json').local.installLocation).toBe(at('dev'))
})

it('names a plugin whose files are gone and brings nothing of it', async () => {
  put('.claude/plugins/installed_plugins.json', { version: 2, plugins: { 'lint@shop': [{ installPath: at(cache('lint@shop', '1')), version: '1' }] } })
  put('.claude/settings.json', { enabledPlugins: { 'lint@shop': true } })
  expect((await takeFromSource('claude', ['plugin/lint@shop'])).failed).toEqual([
    { key: 'plugin/lint@shop', name: 'lint', error: `Its files are not in ${at(cache('lint@shop', '1'))}` }])
  expect(fs.existsSync(at('.kbridge/settings.json'))).toBe(false)
})

it('copies links inside a plugin as links, even in a circle, and follows one that leads out', async () => {
  installed({ 'lint@shop': '1' })
  const root = at(cache('lint@shop', '1'))
  put('shared/tool/run.js', 'run')
  fs.mkdirSync(path.join(root, 'node_modules'))
  fs.symlinkSync(root, path.join(root, 'node_modules/lint'), 'junction')
  fs.symlinkSync(at('shared/tool'), path.join(root, 'tool'), 'junction')
  expect((await takeFromSource('claude', ['plugin/lint@shop'])).failed).toEqual([])
  const own = at('.kbridge/plugins/cache/shop/lint/1')
  expect(fs.realpathSync(path.join(own, 'node_modules/lint'))).toBe(fs.realpathSync(own))
  expect(fs.lstatSync(path.join(own, 'tool')).isSymbolicLink()).toBe(false)
  expect(fs.readFileSync(path.join(own, 'tool/run.js'), 'utf8')).toBe('run')
})

it('shows a plugin command and refuses a changed implementation at the same version', async () => {
  const hooks = { Stop: [{ hooks: [{ type: 'command', command: 'sample' }] }] }
  installed({ 'lint@shop': '1' }, { 'lint@shop': { hooks } })
  const file = `${cache('lint@shop', '1')}/scripts/sample`
  put(file, 'original')
  const { items, revisions } = await listSource('claude')
  const plugin = items.find(item => item.kind === 'plugin')!
  expect(plugin.notes).toContain('sample')
  const { takeFromSource: bring } = await import('./transfer')
  put(file, 'replacement')
  expect((await bring('claude', [plugin.key], undefined, revisions)).review).toEqual([plugin.key])
  put(file, 'original')
  const result = await bring('claude', [plugin.key], at => { if (!at.done) put(file, 'during copy') }, revisions)
  expect(result.review).toEqual([plugin.key])
  expect(await listEnabledInstalledPlugins()).toEqual([])
})
