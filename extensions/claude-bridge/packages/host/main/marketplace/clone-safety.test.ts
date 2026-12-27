import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cloneMarketplace } from './clone'
import { listMarketplaces } from './list'
import { resolvePluginSource } from '../plugins/source'
import { knownMarketplaces, updateOwnMarketplaces } from './known-store'
import { updateInstalledSources } from '../plugins/sub-clone'

const git = vi.hoisted(() => vi.fn())
vi.mock('../lib/git-async', () => ({ runGit: git }))
let home: string
const url = 'https://example.invalid/example.git'
const source = { name: 'demo', source: { source: 'git', url } }
const auth = { username: 'fixture', token: 'synthetic-private' }
const error = 'fatal: failed at https://fixture:synthetic-private@example.invalid/'
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-clone-'))
  vi.spyOn(os, 'homedir').mockReturnValue(home)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  git.mockImplementation(async (args: string[], { cwd = args.at(-1)! } = {}) => {
    fs.mkdirSync(path.join(cwd, '.git'), { recursive: true })
    return { stdout: '' }
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  git.mockReset()
  fs.rmSync(home, { recursive: true, force: true })
})

it('keeps authentication on disk and out of marketplace results', async () => {
  const result = await cloneMarketplace({ name: 'sample', rawInput: url, auth })
  expect(JSON.stringify(knownMarketplaces())).toContain(auth.token)
  expect(JSON.stringify([result, listMarketplaces()])).not.toContain(auth.token)
})

it('redacts errors from clone, plugin fetch and pull including fallback messages', async () => {
  git.mockRejectedValue(Object.assign(new Error(error), { stderr: error, stdout: error }))
  const failure = await cloneMarketplace({ name: 'sample', rawInput: url, auth }).catch(e => String(e))
  const resolved = await resolvePluginSource(source, 'fixture', home)
  fs.mkdirSync(path.join(home, '.kbridge/plugins/sources/fixture/demo/.git'), { recursive: true })
  fs.mkdirSync(path.join(home, '.claude-plugin'))
  fs.writeFileSync(path.join(home, '.claude-plugin/marketplace.json'), JSON.stringify({ plugins: [source] }))
  git.mockRejectedValue(new Error(error))
  fs.writeFileSync(path.join(home, '.kbridge/plugins/installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'demo@fixture': [{ version: '1' }] } }))
  const pull = await updateInstalledSources(home, 'fixture')
  expect(pull).toMatchObject([{ pluginName: 'demo', ok: false }])
  expect(JSON.stringify([failure, resolved, pull, vi.mocked(console.error).mock.calls])).not.toContain(auth.token)
})

it('never clears a non-empty unregistered directory to make room for a clone', async () => {
  const dir = path.join(home, '.kbridge/plugins/marketplaces/sample')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'notes'), 'keep')
  await expect(cloneMarketplace({ name: 'sample', rawInput: url })).rejects.toThrow()
  expect(fs.readFileSync(path.join(dir, 'notes'), 'utf8')).toBe('keep')
  expect(git).not.toHaveBeenCalled()
})

it('preserves a competing checkout after a failed clone and retries without stale staging', async () => {
  const target = path.join(home, '.kbridge/plugins/sources/fixture/demo')
  git.mockImplementationOnce(async () => {
    fs.mkdirSync(target, { recursive: true })
    fs.writeFileSync(path.join(target, 'notes'), 'keep')
    throw new Error('offline')
  })
  expect((await resolvePluginSource(source, 'fixture', home)).dir).toBeNull()
  expect(fs.readFileSync(path.join(target, 'notes'), 'utf8')).toBe('keep')
  expect(fs.readdirSync(path.dirname(target))).toEqual(['demo'])
})

it('shares concurrent requests without exposing a half-cloned checkout', async () => {
  let complete!: () => void
  const gate = new Promise<void>(resolve => { complete = resolve })
  git.mockImplementation(async (_args: string[], { cwd }: { cwd: string }) => {
    fs.mkdirSync(path.join(cwd, '.git'), { recursive: true })
    await gate
    return { stdout: '' }
  })
  const first = resolvePluginSource(source, 'fixture', home)
  await vi.waitFor(() => expect(git).toHaveBeenCalledOnce())
  const second = resolvePluginSource(source, 'fixture', home)
  const visible = fs.existsSync(path.join(home, '.kbridge/plugins/sources/fixture/demo'))
  complete()
  const [a, b] = await Promise.all([first, second])
  expect(visible).toBe(false)
  expect(a.dir).toBe(path.join(home, '.kbridge/plugins/sources/fixture/demo'))
  expect(b).toEqual(a)
  expect(git.mock.calls.filter(([args]) => args[0] === 'init')).toHaveLength(1)
})

it('preserves an existing registration when adding a duplicate directory', async () => {
  await updateOwnMarketplaces(known => { known.sample = { source: { source: 'directory', path: home }, installLocation: home, lastUpdated: 'old' } })
  await expect(cloneMarketplace({ name: 'sample', rawInput: home })).rejects.toMatchObject({ code: 'MARKETPLACE_EXISTS' })
  expect(knownMarketplaces().sample?.lastUpdated).toBe('old')
})
