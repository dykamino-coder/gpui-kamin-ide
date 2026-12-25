import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readJsonObject, writeJsonAtomic } from '../json-settings'
import { registerOptionsHandlers } from './plugins/handlers-options'

const handlers = vi.hoisted(() => new Map<string, (...args: any[]) => Promise<unknown>>())
vi.mock('@kaminide/host-compat', () => ({
  ipcMain: { handle: (name: string, handler: (...args: any[]) => Promise<unknown>) => handlers.set(name, handler) },
}))
vi.mock('../plugins/effective-manifest', () => ({
  readEffectivePluginManifest: async () => ({ userConfig: { legacy: { type: 'string', sensitive: true } } }),
}))

let root: string, settings: string, store: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-json-'))
  vi.spyOn(os, 'homedir').mockReturnValue(root)
  settings = path.join(root, '.claude', 'settings.json')
  store = path.join(root, '.claude', '.credentials.json')
  registerOptionsHandlers(async () => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  handlers.clear()
  fs.rmSync(root, { recursive: true, force: true })
})

it('cleans up after a failed rename without changing the original', () => {
  writeJsonAtomic(settings, { keep: true })
  vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw Error('busy') })
  expect(() => writeJsonAtomic(settings, {})).toThrow('busy')
  expect(readJsonObject(settings)).toEqual({ keep: true })
  expect(fs.readdirSync(path.dirname(settings))).toEqual(['settings.json'])
})

it.skipIf(process.platform === 'win32')('preserves a linked file and creates private settings', () => {
  writeJsonAtomic(settings, {})
  fs.symlinkSync(settings, store)
  writeJsonAtomic(store, { keep: true })
  expect(fs.lstatSync(store).isSymbolicLink()).toBe(true)
  expect(readJsonObject(settings)).toEqual({ keep: true })
  expect(fs.statSync(settings).mode & 0o777).toBe(0o600)
})

it('checks both plugin files before migrating a legacy option', async () => {
  const id = 'fixture@local'
  const save = () => handlers.get('plugins:save-options')!({}, id, {})
  writeJsonAtomic(path.join(root, '.claude/plugins/installed_plugins.json'), { plugins: { [id]: [{ installPath: root }] } })
  const original = { pluginConfigs: { [id]: { options: { legacy: 'synthetic' } } }, unrelated: 42 }
  writeJsonAtomic(settings, original)
  fs.writeFileSync(store, '{"test":')
  await expect(save()).rejects.toThrow('Expected a JSON object')
  expect(readJsonObject(settings)).toEqual(original)
  expect(fs.readFileSync(store, 'utf8')).toBe('{"test":')
  writeJsonAtomic(store, { other: true })
  await save()
  expect(readJsonObject(path.join(root, '.kbridge/credentials.json'))).toEqual({ pluginSecrets: { [id]: { legacy: 'synthetic' } } })
  expect(readJsonObject(path.join(root, '.kbridge/settings.json'))).toEqual({ pluginConfigs: { [id]: { options: {} } } })
  expect(readJsonObject(store)).toEqual({ other: true })
  expect(readJsonObject(settings)).toEqual(original)
})
