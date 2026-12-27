import { beforeEach, afterEach, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { installPluginCache, updatePlugin } from '../../plugins/operations'
import { refreshMarketplaceOnce } from '../../marketplace/refresh'
import { registerInstallHandlers } from './handlers-install'
import { registerSourceHandlers } from './handlers-source'
import { pluginManifestObject } from '../../plugins/manifest-file'

const handlers = vi.hoisted(() => new Map<string, (...args: any[]) => Promise<any>>())
const git = vi.hoisted(() => vi.fn())
vi.mock('../../lib/git-async', () => ({ runGit: git }))
vi.mock('vscode', () => ({}))
vi.mock('@kaminide/host-compat', () => ({
  ipcMain: {
    handle: (name: string, handler: (...args: any[]) => Promise<any>) => handlers.set(name, handler),
  },
  dialog: {
    showOpenDialog: async () => ({
      canceled: false,
      filePaths: [path.join(home, 'picked')],
    }),
  },
  BrowserWindow: { getAllWindows: () => [] },
}))
vi.mock('../../hooks/emit-bridge-event', () => ({
  emitBridgeHookEvent: vi.fn(),
}))

let home: string, settings: string, installed: string
const call = (name: string, ...args: unknown[]) => handlers.get('plugins:' + name)!({}, ...args)
const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'))
function put(file: string, data: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(data))
}
function fixture(name: string, dependencies: string[] = []) {
  const dir = path.join(home, 'market', name)
  put(path.join(dir, '.claude-plugin', 'plugin.json'), {
    name,
    version: '1.0.0',
    dependencies,
  })
  return dir
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-registry-'))
  settings = path.join(home, '.kbridge/settings.json')
  installed = path.join(home, '.kbridge/plugins/installed_plugins.json')
  vi.spyOn(os, 'homedir').mockReturnValue(home)
  registerInstallHandlers(async () => {})
  put(settings, { keep: 42 })
})
afterEach(() => {
  handlers.clear()
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
})

it('repairs once on an unchanged pull and keeps the last good revision when dependencies fail', async () => {
  const published = vi.fn(async () => {})
  registerSourceHandlers()
  const market = path.join(home, 'market')
  const dir = path.join(home, '.kbridge/plugins/sources/local/sample')
  const manifest = path.join(dir, '.claude-plugin/plugin.json')
  put(manifest, { name: 'sample', version: '1.0.0' })
  put(path.join(market, '.claude-plugin/marketplace.json'), {
    plugins: [{ name: 'sample', source: { source: 'url', url: 'https://example.invalid/sample.git' } }],
  })
  put(path.join(home, '.kbridge/plugins/known_marketplaces.json'), {
    local: { installLocation: market },
  })
  fs.mkdirSync(path.join(dir, '.git'))
  let revision = 'a'.repeat(40)
  git.mockImplementation(async ([command]: string[]) => ({ stdout: command === 'pull' ? 'Already up to date.' : revision }))
  await call('install', 'sample', 'local', dir)
  revision = 'c'.repeat(40)
  put(path.join(dir, 'notes.json'), { from: revision })
  const update = () => refreshMarketplaceOnce('local', published)
  expect(await update()).toMatchObject({ ok: true, changed: true })
  const repaired = read(installed)
  expect(await update()).toMatchObject({ ok: true, changed: false })
  expect(published).toHaveBeenCalledOnce()
  revision = 'b'.repeat(40)
  put(manifest, {
    name: 'sample',
    version: '2.0.0',
    dependencies: ['missing'],
  })
  expect(await update()).toMatchObject({ ok: false })
  expect(read(installed)).toEqual(repaired)
  expect(published).toHaveBeenCalledOnce()
  expect(await call('retry-plugin-source', 'sample', 'local')).toEqual({
    ok: true,
  })
  expect(read(manifest).version).toBe('2.0.0')
})

it('blocks removal through a broken graph and reads each installed manifest once', async () => {
  const plugins = {
    'base@local': [{ installPath: fixture('base') }],
    'middle@local': [{ installPath: fixture('middle', ['missing', 'base']) }],
    'sample@local': [{ installPath: fixture('sample', ['middle']) }],
  }
  put(installed, { version: 2, plugins })
  put(settings, { enabledPlugins: { 'middle@local': false } })
  const reads = vi.spyOn(fs, 'readFileSync')
  const result = await call('set-enabled', 'base@local', false)
  expect(result.ok).toBe(false)
  expect(result.error).toContain('sample@local')
  const manifests = reads.mock.calls.filter(([file]) => String(file).endsWith('plugin.json'))
  expect(manifests.length).toBeLessThanOrEqual(3)
  await expect(call('uninstall', 'base', 'local')).rejects.toThrow('sample@local')
  expect(read(installed).plugins).toEqual(plugins)
})

it('keeps dependencies disabled on refresh of a disabled plugin', async () => {
  await call('install', 'base', 'local', fixture('base'))
  const root = fixture('root', ['base'])
  await call('install', 'root', 'local', root)
  const flags = { 'base@local': false, 'root@local': false }
  put(settings, { enabledPlugins: flags })
  await installPluginCache({
    name: 'root',
    marketplace: 'local',
    version: '1.1.0',
    source: root,
    preserveEnabled: true,
  })
  expect(read(settings).enabledPlugins).toEqual(flags)
})

it('aborts refresh if the user disables the plugin while it is being copied', async () => {
  const source = fixture('root')
  await call('install', 'root', 'local', source)
  const before = read(installed)
  const copy = fs.promises.copyFile
  vi.spyOn(fs.promises, 'copyFile').mockImplementationOnce(async (...args) => {
    put(settings, { enabledPlugins: { 'root@local': false } })
    await copy(...args)
  })
  await expect(
    installPluginCache({
      name: 'root',
      marketplace: 'local',
      version: '1.1.0',
      source,
      preserveEnabled: true,
    }),
  ).rejects.toThrow('state changed')
  expect(read(installed)).toEqual(before)
  expect(read(settings).enabledPlugins['root@local']).toBe(false)
})

it('preserves both records when two clients install concurrently', async () => {
  await Promise.all(['one', 'two'].map((name) => call('install', name, 'local', fixture(name))))
  expect(Object.keys(read(installed).plugins).sort()).toEqual(['one@local', 'two@local'])
})

it('commits all dependency switches in one settings replacement', async () => {
  const names = Array.from({ length: 20 }, (_, i) => 'dep-' + i)
  const plugins = Object.fromEntries(names.map((name) => [name + '@local', [{ installPath: fixture(name) }]]))
  put(installed, { version: 2, plugins })
  const spy = vi.spyOn(fs.promises, 'rename')
  await call('install', 'root', 'local', fixture('root', names))
  const saved = read(settings)
  expect(saved.keep).toBe(42)
  expect(Object.keys(saved.enabledPlugins)).toHaveLength(names.length + 1)
  expect(spy.mock.calls.filter(([, destination]) => destination === settings)).toHaveLength(1)
})

it('reads each marketplace catalog once for the source and once per dependency scan and observes the next edit', async () => {
  const market = path.join(home, 'market')
  const known = path.join(home, '.kbridge/plugins/known_marketplaces.json')
  const catalog = path.join(market, '.claude-plugin/marketplace.json')
  const names = Array.from({ length: 40 }, (_, i) => 'dep-' + i)
  const plugins = Object.fromEntries(names.map((name) => [name + '@fixture', [{ installPath: fixture(name) }]]))
  put(installed, { version: 2, plugins })
  put(known, { fixture: { installLocation: market } })
  const source = fixture('root')
  put(catalog, { plugins: [{ name: 'root', dependencies: names }] })
  const reads = vi.spyOn(fs, 'readFileSync')
  const asyncReads = vi.spyOn(fs.promises, 'readFile')
  await call('install', 'root', 'fixture', source)
  expect(reads.mock.calls.filter(([file]) => file === catalog)).toHaveLength(2)
  expect(asyncReads.mock.calls.filter(([file]) => file === catalog)).toHaveLength(0)
  put(catalog, { plugins: [{ name: 'root', dependencies: ['new-missing'] }] })
  await expect(call('install', 'root', 'fixture', source)).rejects.toThrow('new-missing')
})

it('keeps a working version on a missing source and recovers from rejection', async () => {
  await call('install', 'one', 'local', fixture('one'))
  const previous = read(installed)
  const root = previous.plugins['one@local'][0].installPath
  await expect(call('install', 'one', 'local', path.join(home, 'missing'))).rejects.toThrow()
  expect(read(installed)).toEqual(previous)
  expect(fs.existsSync(path.join(root, '.claude-plugin/plugin.json'))).toBe(true)
  await call('install', 'two', 'local', fixture('two'))
  expect(read(installed).plugins['two@local']).toBeDefined()
})

it('unregisters an external plugin without deleting the working directory', async () => {
  const external = fixture('owned')
  put(installed, {
    version: 2,
    plugins: { 'owned@local': [{ installPath: external }] },
  })
  await call('uninstall', 'owned', 'local')
  expect(read(installed).plugins).toEqual({})
  expect(fs.existsSync(external)).toBe(true)
})

it('rolls back registry and staged files if the settings replacement fails', async () => {
  const first = fixture('one')
  await call('install', 'one', 'local', first)
  const before = read(installed)
  const rename = fs.promises.rename.bind(fs.promises)
  vi.spyOn(fs.promises, 'rename').mockImplementation((from, to) => {
    if (to === settings) throw new Error('Settings busy')
    return rename(from, to)
  })
  await expect(call('install', 'two', 'local', fixture('two'))).rejects.toThrow('Settings busy')
  expect(read(installed)).toEqual(before)
  expect(fs.readdirSync(path.join(home, '.kbridge/plugins/cache/local/two'))).toEqual([])
})

it('keeps the previous copy on a failed batch, and the dependencies that a plugin brings', async () => {
  const source = fixture('test')
  put(path.join(source, 'lib/node_modules/used/file.json'), {})
  put(path.join(source, 'lib/__pycache__/made.json'), {})
  put(path.join(source, '.git/config.json'), {})
  fs.symlinkSync(path.join(home, 'nowhere'), path.join(source, 'lib/node_modules/gone'), 'junction')
  put(path.join(source, 'lib/tool.json'), { keep: true })
  await call('install', 'test', 'local', source)
  const before = read(installed)
  const previous = before.plugins['test@local'][0].installPath
  expect(fs.readdirSync(path.join(previous, 'lib')).sort()).toEqual(['node_modules', 'tool.json'])
  expect(fs.readdirSync(path.join(previous, 'lib/node_modules'))).toEqual(['used'])
  expect(fs.existsSync(path.join(previous, '.git'))).toBe(false)
  vi.spyOn(fs.promises, 'copyFile').mockRejectedValueOnce(new Error('Copy failed'))
  await expect(call('install', 'test', 'local', source)).rejects.toThrow('Copy failed')
  expect(read(installed)).toEqual(before)
  expect(fs.readdirSync(path.dirname(previous))).toEqual([path.basename(previous)])
})

it('rejects redirected cache parents before staging', async () => {
  const external = fixture('external')
  const parent = path.join(home, '.kbridge/plugins/cache/local')
  fs.mkdirSync(parent, { recursive: true })
  fs.symlinkSync(external, path.join(parent, 'one'), 'junction')
  await expect(call('install', 'one', 'local', fixture('one'))).rejects.toThrow('Linked')
  expect(fs.readdirSync(external)).toEqual(['.claude-plugin'])
})

it('does not publish an install when settings are malformed', async () => {
  put(settings, { enabledPlugins: [] })
  await expect(call('install', 'one', 'local', fixture('one'))).rejects.toThrow()
  expect(fs.existsSync(installed)).toBe(false)
})

it('rejects marketplace folders and reads BOM-prefixed local metadata consistently', async () => {
  const dir = path.join(home, 'picked', '.claude-plugin')
  put(path.join(dir, 'marketplace.json'), { plugins: [] })
  await expect(call('install-local')).rejects.toThrow('marketplace')
  expect(fs.existsSync(installed)).toBe(false)
  fs.rmSync(dir, { recursive: true })
  await expect(call('install-local')).rejects.toThrow('There is no plugin')
  put(path.join(home, 'picked/SKILL.md'), 'Tidy up')
  await expect(call('install-local')).rejects.toThrow('a skill, not a plugin')
  expect(fs.existsSync(installed)).toBe(false)
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, 'plugin.json'), '\uFEFF{"name":"picked-plugin","version":"2.1.0"}')
  const plugin = await call('install-local')
  expect(plugin).toMatchObject({ name: 'picked-plugin', version: '2.1.0' })
  expect(pluginManifestObject(plugin.installPath)).toEqual({
    name: 'picked-plugin',
    version: '2.1.0',
  })
})

it('keeps the existing cache when a declared source goes missing despite a same-name sibling', async () => {
  registerSourceHandlers()
  const market = path.join(home, 'market')
  put(path.join(home, '.kbridge/plugins/known_marketplaces.json'), {
    test: { source: { source: 'directory', path: market }, installLocation: market },
  })
  put(path.join(market, '.claude-plugin/marketplace.json'), {
    plugins: [{ name: 'sample', source: './sample' }],
  })
  await call('install', 'sample', 'test', fixture('sample'))
  put(path.join(market, '.claude-plugin/marketplace.json'), {
    plugins: [{ name: 'sample', source: './missing' }],
  })
  const before = read(installed)
  expect(await call('get-source-path', 'sample', 'test')).toBe(before.plugins['sample@test'][0].installPath)
  await expect(call('get-source-path', 'absent', 'nowhere')).rejects.toThrow('Marketplace not found')
  await expect(updatePlugin('sample@test')).rejects.toThrow('not found')
  expect(read(installed)).toEqual(before)
})
