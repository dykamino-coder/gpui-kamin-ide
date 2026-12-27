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
  settings = path.join(root, '.kbridge', 'settings.json')
  store = path.join(root, '.kbridge', 'credentials.json')
  registerOptionsHandlers(async () => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  handlers.clear()
  fs.rmSync(root, { recursive: true, force: true })
})

it('cleans up after a failed rename without changing the original', async () => {
  await writeJsonAtomic(settings, { keep: true })
  vi.spyOn(fs.promises, 'rename').mockImplementationOnce(() => { throw Error('busy') })
  await expect(writeJsonAtomic(settings, {})).rejects.toThrow('busy')
  expect(readJsonObject(settings)).toEqual({ keep: true })
  expect(fs.readdirSync(path.dirname(settings))).toEqual(['settings.json'])
})

it.skipIf(process.platform === 'win32')('preserves a linked file and creates private settings', async () => {
  await writeJsonAtomic(settings, {})
  fs.symlinkSync(settings, store)
  await writeJsonAtomic(store, { keep: true })
  expect(fs.lstatSync(store).isSymbolicLink()).toBe(true)
  expect(readJsonObject(settings)).toEqual({ keep: true })
  expect(fs.statSync(settings).mode & 0o777).toBe(0o600)
})

it('checks both plugin files before migrating a legacy option', async () => {
  const id = 'fixture@local'
  const save = () => handlers.get('plugins:save-options')!({}, id, {})
  await writeJsonAtomic(path.join(root, '.kbridge/plugins/installed_plugins.json'), { plugins: { [id]: [{ installPath: root }] } })
  const original = { pluginConfigs: { [id]: { options: { legacy: 'synthetic' } } }, unrelated: 42 }
  await writeJsonAtomic(settings, original)
  fs.writeFileSync(store, '{"test":')
  await expect(save()).rejects.toThrow('Expected a JSON object')
  expect(readJsonObject(settings)).toEqual(original)
  expect(fs.readFileSync(store, 'utf8')).toBe('{"test":')
  await writeJsonAtomic(store, { other: true })
  await save()
  expect(readJsonObject(store)).toEqual({ other: true, pluginSecrets: { [id]: { legacy: 'synthetic' } } })
  expect(readJsonObject(settings)).toEqual({ pluginConfigs: { [id]: { options: {} } }, unrelated: 42 })
})
