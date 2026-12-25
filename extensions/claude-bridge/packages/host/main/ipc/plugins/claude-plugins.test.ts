// Plugins of Claude Code in Bridge: they are used and can be changed, and
// nothing under ~/.claude is written.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { listEnabledInstalledPlugins } from '../../plugins/enabled'
import { loadPluginOptions } from '../../plugins/options'
import { pluginDataDir } from '../../plugins/plugin-id'
import { registerInstallHandlers, installPluginCache } from './handlers-install'
import { registerOptionsHandlers } from './handlers-options'

const handlers = vi.hoisted(() => new Map<string, (...args: any[]) => Promise<any>>())
const told = vi.hoisted(() => vi.fn())
vi.mock('vscode', () => ({}))
vi.mock('@kaminide/host-compat', () => ({
  ipcMain: { handle: (name: string, handler: (...args: any[]) => Promise<any>) => handlers.set(name, handler) },
  BrowserWindow: { getAllWindows: () => [] },
}))
vi.mock('../../hooks/emit-bridge-event', () => ({ emitBridgeHookEvent: vi.fn() }))
vi.mock('../../../human-window', () => ({ humanWindow: { showWarningMessage: told } }))

const ID = 'lint@shop'
const userConfig = { level: { type: 'string' }, key: { type: 'string', sensitive: true } }
let home: string, theirs: string, before: Record<string, string>
const call = (name: string, ...args: unknown[]) => handlers.get('plugins:' + name)!({}, ...args)
const own = (file: string) => path.join(home, '.kbridge', file)
const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'))
const put = (file: string, value: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
}
const claudeFiles = () => {
  const root = path.join(home, '.claude')
  return Object.fromEntries((fs.readdirSync(root, { recursive: true }) as string[]).sort()
    .filter((file) => fs.statSync(path.join(root, file)).isFile())
    .map((file) => [file, fs.readFileSync(path.join(root, file), 'utf8')]))
}
const active = async () => (await listEnabledInstalledPlugins()).map((plugin) => [plugin.key, plugin.source])
const newVersion = () => {
  const source = path.join(home, 'source')
  put(path.join(source, '.claude-plugin/plugin.json'), { name: 'lint', version: '2.0.0', userConfig })
  return installPluginCache({ name: 'lint', marketplace: 'shop', source, preserveEnabled: true })
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-claude-plugins-'))
  vi.spyOn(os, 'homedir').mockReturnValue(home)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  theirs = path.join(home, '.claude/plugins/cache/shop/lint/1.0.0')
  put(path.join(theirs, '.claude-plugin/plugin.json'), { name: 'lint', version: '1.0.0', userConfig })
  put(path.join(home, '.claude/plugins/installed_plugins.json'), { version: 2, plugins: { [ID]: [{ installPath: theirs, version: '1.0.0', scope: 'user' }] } })
  put(path.join(home, '.claude/plugins/data/lint-shop/state.txt'), 'kept')
  put(path.join(home, '.claude/settings.json'), { enabledPlugins: { [ID]: true }, pluginConfigs: { [ID]: { options: { level: 'high' } } } })
  put(path.join(home, '.claude/.credentials.json'), { pluginSecrets: { [ID]: { key: 'synthetic' } } })
  registerInstallHandlers(async () => {})
  registerOptionsHandlers(async () => {})
  before = claudeFiles()
})
afterEach(() => {
  try {
    expect(claudeFiles()).toEqual(before)
  } finally {
    handlers.clear()
    told.mockReset()
    vi.restoreAllMocks()
    fs.rmSync(home, { recursive: true, force: true })
  }
})

it('turns one off and on again in its own settings', async () => {
  expect(await call('set-enabled', ID, false)).toMatchObject({ ok: true })
  expect(await active()).toEqual([])
  expect(read(own('settings.json')).enabledPlugins).toEqual({ [ID]: false })
  expect(await call('set-enabled', ID, true)).toMatchObject({ ok: true })
  expect(await active()).toEqual([[ID, 'claude']])
  expect(fs.existsSync(own('plugins/installed_plugins.json'))).toBe(false)
})

it('says where to uninstall one', async () => {
  await expect(call('uninstall', 'lint', 'shop')).rejects.toThrow('installed in Claude Code')
  expect(await active()).toEqual([[ID, 'claude']])
})

it('updates one as a copy of its own that keeps the switch, the options and the data', async () => {
  expect(pluginDataDir(ID)).toBe(path.join(home, '.claude/plugins/data/lint-shop'))
  const { cacheDir } = await newVersion()
  expect(cacheDir.startsWith(own('plugins/cache/shop/lint'))).toBe(true)
  expect(await active()).toEqual([[ID, 'bridge']])
  expect(read(own('settings.json')).enabledPlugins).toEqual({ [ID]: true })
  expect(loadPluginOptions(ID)).toEqual({ level: 'high', key: 'synthetic' })
  expect(pluginDataDir(ID)).toBe(own('plugins/data/lint-shop'))
  expect(fs.readFileSync(path.join(pluginDataDir(ID), 'state.txt'), 'utf8')).toBe('kept')
})

it('does not start the plugin of Claude Code when its own copy is removed', async () => {
  const { cacheDir } = await newVersion()
  await call('uninstall', 'lint', 'shop')
  expect(fs.existsSync(cacheDir)).toBe(false)
  expect(read(own('plugins/installed_plugins.json')).plugins).toEqual({})
  expect(await active()).toEqual([])
  await call('set-enabled', ID, true)
  expect(await active()).toEqual([[ID, 'claude']])
})

it('leaves no data behind when the copy was not published', async () => {
  vi.spyOn(fs.promises, 'copyFile').mockRejectedValueOnce(new Error('Copy failed'))
  await expect(newVersion()).rejects.toThrow('Copy failed')
  expect(pluginDataDir(ID)).toBe(path.join(home, '.claude/plugins/data/lint-shop'))
  expect(await active()).toEqual([[ID, 'claude']])
})

it('saves options in its own files, starting from those of Claude Code', async () => {
  await call('save-options', ID, { level: 'low' })
  expect(loadPluginOptions(ID)).toEqual({ level: 'low', key: 'synthetic' })
  expect(read(own('settings.json')).pluginConfigs[ID].options).toEqual({ level: 'low' })
  expect(read(own('credentials.json')).pluginSecrets[ID]).toEqual({ key: 'synthetic' })
  if (process.platform !== 'win32') expect(fs.statSync(own('credentials.json')).mode & 0o777).toBe(0o600)
})

it('sets aside its own list when it cannot be read, says so and goes on', async () => {
  put(own('plugins/installed_plugins.json'), '{"version": 2,')
  await newVersion()
  expect(told).toHaveBeenCalledWith(expect.stringContaining('installed_plugins.json'))
  const kept = fs.readdirSync(own('plugins')).find((name) => name.includes('.unreadable-'))!
  expect(fs.readFileSync(own('plugins/' + kept), 'utf8')).toBe('{"version": 2,')
  expect(await active()).toEqual([[ID, 'bridge']])
})
