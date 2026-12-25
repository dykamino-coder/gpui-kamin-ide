import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installedPluginPaths, listEnabledInstalledPlugins } from './enabled'
import { installedPluginRows } from './installed'
import { loadPluginOptions } from './options'

type Folder = '.kbridge' | '.claude'
let home: string
const put = (file: string, value: unknown) => {
  const target = path.join(home, file)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value))
  return target
}
/** An installed copy of a plugin; its folder says whose it is. */
const row = (folder: Folder, id: string, extra = {}) => {
  const installPath = path.dirname(put(`${folder}/copy/${id}/plugin.json`, { name: id.split('@')[0] }))
  return { installPath, ...extra }
}
const installed = (folder: Folder, plugins: Record<string, object[]>) =>
  put(`${folder}/plugins/installed_plugins.json`, { version: 2, plugins })
const active = async (cwd?: string) =>
  (await listEnabledInstalledPlugins(cwd ? { cwd } : undefined)).map((plugin) => [plugin.key, plugin.source])

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-sources-'))
  vi.spyOn(os, 'homedir').mockReturnValue(home)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
})

it('lists the plugins of both folders and uses the own copy of one that is in both', async () => {
  installed('.claude', { 'lint@shop': [row('.claude', 'lint@shop')], 'format@shop': [row('.claude', 'format@shop')] })
  installed('.kbridge', { 'lint@shop': [row('.kbridge', 'lint@shop')], 'own@shop': [row('.kbridge', 'own@shop')] })
  expect(await active()).toEqual([['format@shop', 'claude'], ['lint@shop', 'bridge'], ['own@shop', 'bridge']])
  expect(installedPluginRows()['lint@shop']!.map((entry) => entry.source)).toEqual(['bridge', 'claude'])
})

it('switches a plugin of Claude Code without its settings', async () => {
  installed('.claude', { 'lint@shop': [row('.claude', 'lint@shop')], 'format@shop': [row('.claude', 'format@shop')] })
  put('.claude/settings.json', { enabledPlugins: { 'lint@shop': true, 'format@shop': false } })
  expect(await active()).toEqual([['lint@shop', 'claude']])
  put('.kbridge/settings.json', { enabledPlugins: { 'lint@shop': false, 'format@shop': true } })
  expect(await active()).toEqual([['format@shop', 'claude']])
})

it('takes all options of a plugin from one folder', () => {
  installed('.claude', { 'lint@shop': [row('.claude', 'lint@shop')] })
  put('.claude/settings.json', { pluginConfigs: { 'lint@shop': { options: { level: 'high', removed: 'later' } } } })
  put('.claude/.credentials.json', { pluginSecrets: { 'lint@shop': { key: 'theirs' } } })
  expect(loadPluginOptions('lint@shop')).toEqual({ level: 'high', removed: 'later', key: 'theirs' })
  put('.kbridge/settings.json', { pluginConfigs: { 'lint@shop': { options: { level: 'low' } } } })
  put('.kbridge/credentials.json', { pluginSecrets: { 'lint@shop': { key: 'ours' } } })
  expect(loadPluginOptions('lint@shop')).toEqual({ level: 'low', key: 'ours' })
})

it('uses an install for the project before the one for the person, folder by folder', () => {
  const project = path.join(home, 'work')
  const theirs = row('.claude', 'lint@shop', { scope: 'project', projectPath: project })
  installed('.claude', { 'lint@shop': [theirs, row('.claude', 'lint@shop', { scope: 'user' })] })
  expect(installedPluginPaths({ cwd: project }).get('lint@shop')).toMatchObject({ source: 'claude', installPath: theirs.installPath })
  installed('.kbridge', { 'lint@shop': [row('.kbridge', 'lint@shop')] })
  expect(installedPluginPaths({ cwd: project }).get('lint@shop')).toMatchObject({ source: 'bridge' })
})

it('of two active plugins with one name uses its own', async () => {
  installed('.claude', { 'lint@a': [row('.claude', 'lint@a')] })
  installed('.kbridge', { 'lint@b': [row('.kbridge', 'lint@b')] })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  expect(await active()).toEqual([['lint@b', 'bridge']])
})

it.each(['.claude', '.kbridge'] as const)('keeps the other list when %s cannot be read, names the file and leaves it', async (broken) => {
  const other = broken === '.claude' ? '.kbridge' : '.claude'
  installed(other, { 'lint@shop': [row(other, 'lint@shop')] })
  const file = put(`${broken}/plugins/installed_plugins.json`, '{"version": 2,')
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  expect((await active()).map(([key]) => key)).toEqual(['lint@shop'])
  expect(warn).toHaveBeenCalledWith(expect.stringContaining(file))
  expect(fs.readFileSync(file, 'utf-8')).toBe('{"version": 2,')
})

it('reads its own folder where KBRIDGE_HOME says', async () => {
  installed('.kbridge', { 'lint@shop': [row('.kbridge', 'lint@shop')] })
  vi.stubEnv('KBRIDGE_HOME', path.join(home, 'elsewhere'))
  expect(await active()).toEqual([])
  vi.stubEnv('KBRIDGE_HOME', path.join(home, '.kbridge'))
  expect(await active()).toEqual([['lint@shop', 'bridge']])
})
