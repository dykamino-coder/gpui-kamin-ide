import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installedPluginPaths, listEnabledInstalledPlugins } from './enabled'
import { loadPluginOptions } from './options'

let home: string
const put = (file: string, value: unknown) => {
  const target = path.join(home, file)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value))
  return target
}
/** An installed copy of a plugin. */
const row = (id: string, extra = {}, folder = '.kbridge') => {
  const installPath = path.dirname(put(`${folder}/copy/${id}/plugin.json`, { name: id.split('@')[0] }))
  return { installPath, ...extra }
}
const installed = (plugins: Record<string, object[]>, folder = '.kbridge') =>
  put(`${folder}/plugins/installed_plugins.json`, { version: 2, plugins })
const active = async () => (await listEnabledInstalledPlugins()).map(({ key }) => key)

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-sources-'))
  vi.spyOn(os, 'homedir').mockReturnValue(home)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
})

it('uses the plugins of its own folder, their switches and options, and nothing of Claude Code', async () => {
  installed({ 'theirs@shop': [row('theirs@shop', {}, '.claude')], 'lint@shop': [row('lint@shop', {}, '.claude')] }, '.claude')
  put('.claude/settings.json', { enabledPlugins: { 'lint@shop': false }, pluginConfigs: { 'lint@shop': { options: { level: 'theirs' } } } })
  put('.claude/.credentials.json', { pluginSecrets: { 'lint@shop': { key: 'theirs' } } })
  expect(await active()).toEqual([])
  expect(loadPluginOptions('lint@shop')).toEqual({})
  installed({ 'lint@shop': [row('lint@shop')], 'off@shop': [row('off@shop')] })
  put('.kbridge/settings.json', { enabledPlugins: { 'off@shop': false }, pluginConfigs: { 'lint@shop': { options: { level: 'low' } } } })
  put('.kbridge/credentials.json', { pluginSecrets: { 'lint@shop': { key: 'ours' } } })
  expect(await active()).toEqual(['lint@shop'])
  expect(loadPluginOptions('lint@shop')).toEqual({ level: 'low', key: 'ours' })
})

it('uses an install for the project before the one for the person', () => {
  const project = path.join(home, 'work')
  const forProject = row('lint@shop', { scope: 'project', projectPath: project })
  const forPerson = { ...row('lint@shop-user'), scope: 'user' }
  installed({ 'lint@shop': [forPerson, forProject] })
  expect(installedPluginPaths({ cwd: project }).get('lint@shop')).toBe(forProject.installPath)
  expect(installedPluginPaths({ cwd: home }).get('lint@shop')).toBe(forPerson.installPath)
})

it('names a list that cannot be read and leaves it', async () => {
  const file = put('.kbridge/plugins/installed_plugins.json', '{"version": 2,')
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  expect(await active()).toEqual([])
  expect(warn).toHaveBeenCalledWith(expect.stringContaining(file))
  expect(fs.readFileSync(file, 'utf-8')).toBe('{"version": 2,')
})

it('reads its own folder where KBRIDGE_HOME says', async () => {
  installed({ 'lint@shop': [row('lint@shop')] })
  vi.stubEnv('KBRIDGE_HOME', path.join(home, 'elsewhere'))
  expect(await active()).toEqual([])
  vi.stubEnv('KBRIDGE_HOME', path.join(home, '.kbridge'))
  expect(await active()).toEqual(['lint@shop'])
})
