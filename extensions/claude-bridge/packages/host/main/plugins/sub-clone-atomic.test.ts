import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { syncPluginCacheFromSubClone } from './sub-clone'

const fixture = vi.hoisted(() => ({ home: '' }))
vi.mock('os', async original => ({
  ...(await original<typeof import('node:os')>()),
  default: { ...(await original<typeof import('node:os')>()), homedir: () => fixture.home },
}))
let root = '', source = '', installed = '', oldCache = '', parent = ''
const revision = 'b'.repeat(40)
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'inc-0044-atomic-'))
  fixture.home = root
  source = path.join(root, 'market', 'plugins', 'synthetic')
  fs.mkdirSync(path.join(source, '.claude-plugin'), { recursive: true })
  fs.writeFileSync(path.join(source, 'payload.txt'), 'new payload')
  installed = path.join(root, '.kbridge', 'plugins', 'installed_plugins.json')
  parent = path.join(root, '.kbridge', 'plugins', 'cache', 'fixture', 'synthetic')
  oldCache = path.join(parent, '1.0.0')
  fs.mkdirSync(oldCache, { recursive: true })
  fs.writeFileSync(path.join(oldCache, 'payload.txt'), 'working payload')
  fs.writeFileSync(installed, JSON.stringify({ version: 2, plugins: {
    'synthetic@fixture': [{ version: '1.0.0', installPath: oldCache, scope: 'user' }],
    'unrelated@fixture': [{ installPath: 'synthetic-unrelated', version: '7' }],
  } }))
})
afterEach(() => {
  vi.restoreAllMocks()
  const resolved = path.resolve(root)
  if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('inc-0044-atomic-')) {
    throw new Error('Unexpected fixture cleanup path')
  }
  fs.rmSync(resolved, { recursive: true, force: true })
})

it.each(['1.0.0', '2.0.0'].flatMap(version =>
  ['copy', 'metadata write', 'payload rename', 'metadata rename'].map(failure => ({ version, failure })),
))('preserves the working cache and metadata after $failure ($version), then converges', async ({ version, failure }) => {
  fs.writeFileSync(path.join(source, '.claude-plugin', 'plugin.json'), JSON.stringify({ version }))
  const before = fs.readFileSync(installed, 'utf8')
  const copy = fs.promises.copyFile.bind(fs.promises), open = fs.promises.open.bind(fs.promises), rename = fs.promises.rename.bind(fs.promises)
  if (failure === 'copy') vi.spyOn(fs.promises, 'copyFile').mockImplementation(async (from, to, mode) => {
    await copy(from, to, mode)
    throw new Error('Synthetic partial copy failure')
  })
  if (failure === 'metadata write') vi.spyOn(fs.promises, 'open').mockImplementation(async (...args) => {
    const handle = await open(...args)
    if (String(args[0]).startsWith(installed + '.')) vi.spyOn(handle, 'writeFile').mockImplementationOnce(async () => {
      await handle.write('{')
      throw new Error('Synthetic partial metadata write failure')
    })
    return handle
  })
  if (failure === 'payload rename') vi.spyOn(fs.promises, 'rename').mockRejectedValue(new Error('Synthetic Windows rename lock'))
  if (failure === 'metadata rename') vi.spyOn(fs.promises, 'rename').mockImplementation((from, to) => {
    if (String(to) === installed) throw new Error('Synthetic Windows rename lock')
    return rename(from, to)
  })
  const result = await syncPluginCacheFromSubClone('synthetic', 'fixture', path.join(root, 'market'), revision)
  expect(result.ok).toBe(false)
  expect(fs.readFileSync(installed, 'utf8')).toBe(before)
  expect(fs.readFileSync(path.join(oldCache, 'payload.txt'), 'utf8')).toBe('working payload')
  expect(fs.readdirSync(parent)).toEqual(['1.0.0'])
  expect(fs.readdirSync(path.dirname(installed))).not.toContain(expect.stringMatching(/\.tmp$/))
  vi.restoreAllMocks()
  expect((await syncPluginCacheFromSubClone('synthetic', 'fixture', path.join(root, 'market'), revision)).ok).toBe(true)
  const data = JSON.parse(fs.readFileSync(installed, 'utf8'))
  const entry = data.plugins['synthetic@fixture'][0]
  expect(entry.version).toBe(version)
  expect(entry.sourceRevision).toBe(revision)
  expect(entry.installPath).not.toBe(oldCache)
  expect(fs.readFileSync(path.join(entry.installPath, 'payload.txt'), 'utf8')).toBe('new payload')
  expect(fs.readFileSync(path.join(oldCache, 'payload.txt'), 'utf8')).toBe('working payload')
  expect(data.plugins['unrelated@fixture']).toEqual(JSON.parse(before).plugins['unrelated@fixture'])
  const repeatedCopy = vi.spyOn(fs.promises, 'copyFile')
  expect((await syncPluginCacheFromSubClone('synthetic', 'fixture', path.join(root, 'market'), revision)).changed).toBe(false)
  expect(repeatedCopy).not.toHaveBeenCalled()
})

it('holds the registry queue through rollback when a dependent switch fails', async () => {
  const { PluginRegistry } = await import('./registry')
  const { changeOwn } = await import('../own-files')
  const settings = path.join(root, '.kbridge', 'settings.json')
  fs.writeFileSync(settings, JSON.stringify({ enabledPlugins: { 'synthetic@fixture': true } }))
  const before = JSON.parse(fs.readFileSync(installed, 'utf8'))
  let release!: () => void, ready!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const blocked = new Promise<void>(resolve => { ready = resolve })
  const rename = fs.promises.rename
  vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
    if (to !== settings) return rename(from, to)
    ready()
    await gate
    throw new Error('Disk full')
  })
  const removal = new PluginRegistry().uninstall('synthetic', 'fixture')
  await blocked
  const next = changeOwn('installedPlugins', data => { data.marker = true })
  release()
  await expect(removal).rejects.toThrow('Disk full')
  await next
  expect(JSON.parse(fs.readFileSync(installed, 'utf8'))).toEqual({ ...before, marker: true })
  expect(fs.existsSync(oldCache)).toBe(true)
})
