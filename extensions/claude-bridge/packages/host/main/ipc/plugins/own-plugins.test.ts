// Changing the plugins in Bridge's folder: the switch, a new version, options and removal.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bridgeStatePath, initBridgeState } from '../../bridge-state'
import { listEnabledInstalledPlugins } from '../../plugins/enabled'
import { loadPluginOptions } from '../../plugins/options'
import { pluginDataDir } from '../../plugins/plugin-id'
import { installPluginCache } from '../../plugins/operations'
import { registerInstallHandlers } from './handlers-install'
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
let home: string, first: string
const call = (name: string, ...args: unknown[]) => handlers.get('plugins:' + name)!({}, ...args)
const own = (file: string) => path.join(home, '.kbridge', file)
const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'))
const put = (file: string, value: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
}
const active = async () => (await listEnabledInstalledPlugins()).map(({ key, installPath }) => [key, installPath])
const newVersion = () => {
  const source = path.join(home, 'source')
  put(path.join(source, '.claude-plugin/plugin.json'), { name: 'lint', version: '2.0.0', userConfig })
  return installPluginCache({ name: 'lint', marketplace: 'shop', source, preserveEnabled: true })
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-own-plugins-'))
  vi.spyOn(os, 'homedir').mockReturnValue(home)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  first = own('plugins/cache/shop/lint/1.0.0')
  put(path.join(first, '.claude-plugin/plugin.json'), { name: 'lint', version: '1.0.0', userConfig })
  put(own('plugins/installed_plugins.json'), { version: 2, plugins: { [ID]: [{ installPath: first, version: '1.0.0', scope: 'user' }] } })
  put(own('plugins/data/lint-shop/state.txt'), 'kept')
  put(own('settings.json'), { enabledPlugins: { [ID]: true }, pluginConfigs: { [ID]: { options: { level: 'high' } } } })
  put(own('credentials.json'), { pluginSecrets: { [ID]: { key: 'synthetic' } } })
  initBridgeState(own('state'))
  registerInstallHandlers(async () => {})
  registerOptionsHandlers(async () => {})
})
afterEach(() => {
  handlers.clear()
  told.mockReset()
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
})

it('turns one off and on again', async () => {
  expect(await call('set-enabled', ID, false)).toMatchObject({ ok: true })
  expect(await active()).toEqual([])
  expect(read(own('settings.json')).enabledPlugins).toEqual({ [ID]: false })
  expect(await call('set-enabled', ID, true)).toMatchObject({ ok: true })
  expect(await active()).toEqual([[ID, first]])
})

it('updates one beside the used copy and keeps the switch, the options and the data', async () => {
  const { cacheDir } = await newVersion()
  expect(cacheDir.startsWith(own('plugins/cache/shop/lint'))).toBe(true)
  expect(fs.existsSync(first)).toBe(true)
  expect(await active()).toEqual([[ID, cacheDir]])
  expect(read(own('settings.json')).enabledPlugins).toEqual({ [ID]: true })
  expect(loadPluginOptions(ID)).toEqual({ level: 'high', key: 'synthetic' })
  expect(pluginDataDir(ID)).toBe(own('plugins/data/lint-shop'))
  expect(fs.readFileSync(path.join(pluginDataDir(ID), 'state.txt'), 'utf8')).toBe('kept')
})

it('removes one with its files, its switch and the review of its hooks', async () => {
  const { cacheDir } = await newVersion()
  put(bridgeStatePath('plugin-hook-approvals.json'), { [ID]: ['seen'], 'other@shop': ['seen'] })
  await call('uninstall', 'lint', 'shop')
  expect(fs.existsSync(cacheDir)).toBe(false)
  expect(read(own('plugins/installed_plugins.json')).plugins).toEqual({})
  expect(read(own('settings.json')).enabledPlugins).toEqual({})
  expect(await active()).toEqual([])
  expect(read(bridgeStatePath('plugin-hook-approvals.json'))).toEqual({ 'other@shop': ['seen'] })
})

it('goes on with the used copy when a new one was not published', async () => {
  vi.spyOn(fs.promises, 'copyFile').mockRejectedValueOnce(new Error('Copy failed'))
  await expect(newVersion()).rejects.toThrow('Copy failed')
  expect(await active()).toEqual([[ID, first]])
})

it('saves options and keeps a secret that was not entered again', async () => {
  await call('save-options', ID, { level: 'low' })
  expect(loadPluginOptions(ID)).toEqual({ level: 'low', key: 'synthetic' })
  expect(read(own('settings.json')).pluginConfigs[ID].options).toEqual({ level: 'low' })
  expect(read(own('credentials.json')).pluginSecrets[ID]).toEqual({ key: 'synthetic' })
  if (process.platform !== 'win32') expect(fs.statSync(own('credentials.json')).mode & 0o777).toBe(0o600)
})

it('sets aside its own list when it cannot be read, says so and goes on', async () => {
  put(own('plugins/installed_plugins.json'), '{"version": 2,')
  const { cacheDir } = await newVersion()
  expect(told).toHaveBeenCalledWith(expect.stringContaining('installed_plugins.json'))
  const kept = fs.readdirSync(own('plugins')).find((name) => name.includes('.unreadable-'))!
  expect(fs.readFileSync(own('plugins/' + kept), 'utf8')).toBe('{"version": 2,')
  expect(await active()).toEqual([[ID, cacheDir]])
})
