import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { refreshAllMarketplaces } from './refresh'
const fixture = vi.hoisted(() => ({ home: '', failingPull: false }))
vi.mock('os', async (original) => ({
  ...(await original<typeof import('node:os')>()),
  default: {
    ...(await original<typeof import('node:os')>()),
    homedir: () => fixture.home,
  },
}))
vi.mock('../lib/git-async', () => ({
  runGit: async (args: string[]) => {
    if (fixture.failingPull) throw new Error('Synthetic offline failure')
    return {
      stdout: args[0] === 'rev-parse' ? 'a'.repeat(40) + '\n' : 'Already up to date.',
      stderr: '',
      code: 0,
    }
  },
}))
vi.mock('../hooks/emit-bridge-event', () => ({ emitBridgeHookEvent: vi.fn() }))
let root = ''
let plugins = ''
let source = ''
let installed = ''
const readInstalled = () => JSON.parse(fs.readFileSync(installed, 'utf8'))
const pending = new Set<Promise<unknown>>()
function refresh(...args: Parameters<typeof refreshAllMarketplaces>) {
  const task = refreshAllMarketplaces(...args)
  pending.add(task)
  void task.then(
    () => pending.delete(task),
    () => pending.delete(task),
  )
  return task
}
function setup(
  options: {
    autoUpdate?: boolean
    git?: boolean
    directory?: boolean
    installed?: boolean
  } = {},
) {
  const market = path.join(root, 'market')
  source = path.join(market, 'plugins', 'synthetic')
  fs.mkdirSync(path.join(source, '.claude-plugin'), { recursive: true })
  if (options.git !== false) fs.mkdirSync(path.join(source, '.git'))
  fs.writeFileSync(
    path.join(source, '.claude-plugin', 'plugin.json'),
    JSON.stringify({ name: 'synthetic', version: '2.0.0' }),
  )
  fs.writeFileSync(path.join(source, 'payload.txt'), 'new source bytes')
  fs.mkdirSync(plugins, { recursive: true })
  fs.writeFileSync(
    path.join(plugins, 'known_marketplaces.json'),
    JSON.stringify({
      fixture: {
        installLocation: market,
        autoUpdate: options.autoUpdate,
        source: { source: options.directory ? 'directory' : 'git' },
      },
    }),
  )
  const oldCache = path.join(plugins, 'cache', 'fixture', 'synthetic', '1.0.0')
  fs.mkdirSync(oldCache, { recursive: true })
  fs.writeFileSync(path.join(oldCache, 'payload.txt'), 'old installed bytes')
  fs.writeFileSync(
    installed,
    JSON.stringify({
      version: 2,
      plugins:
        options.installed === false
          ? {}
          : {
              'synthetic@fixture': [
                {
                  version: '1.0.0',
                  installPath: oldCache,
                  scope: 'user',
                  installedAt: '2026-01-01',
                },
              ],
            },
    }),
  )
}
beforeEach(() => {
  // This suite checks publication order and bytes read by the next launch.
  // Keep real copies and atomic renames; disk durability is covered separately.
  vi.spyOn(fs, 'fsyncSync').mockImplementation(() => {})
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'inc-0044-'))
  fixture.home = root
  fixture.failingPull = false
  plugins = path.join(root, '.claude', 'plugins')
  installed = path.join(plugins, 'installed_plugins.json')
})
afterEach(async () => {
  while (pending.size) await Promise.allSettled([...pending])
  vi.restoreAllMocks()
  const resolved = path.resolve(root)
  if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('inc-0044-'))
    throw new Error('Unexpected fixture cleanup path')
  fs.rmSync(resolved, { recursive: true, force: true })
})
describe('startup source/cache convergence (INC-2026-0044)', () => {
  beforeEach(() => setup())
  it('repairs an older installed cache after an already advanced source has an unchanged pull', async () => {
    const sweep = await refresh()
    expect(sweep.ok).toBe(true)
    const entry = readInstalled().plugins['synthetic@fixture'][0]
    expect(entry.version).toBe('2.0.0')
    expect(fs.readFileSync(path.join(entry.installPath, 'payload.txt'), 'utf8')).toBe('new source bytes')
    expect(sweep.results[0]?.changed).toBe(true)
  })
  it('refuses broken dependencies without publishing or restarting services', async () => {
    const before = fs.readFileSync(installed, 'utf8')
    const reload = vi.fn()
    fs.writeFileSync(
      path.join(source, '.claude-plugin/plugin.json'),
      JSON.stringify({
        name: 'synthetic',
        version: '2.0.0',
        dependencies: ['missing'],
      }),
    )
    const result = await refresh(undefined, reload)
    expect(result.ok).toBe(false)
    expect(result.results[0]?.error).toContain('missing')
    expect(fs.readFileSync(installed, 'utf8')).toBe(before)
    expect(reload).not.toHaveBeenCalled()
  })

  it('reports cache-copy failure and repairs it on the next unchanged launch', async () => {
    const before = fs.readFileSync(installed, 'utf8')
    const oldCache = readInstalled().plugins['synthetic@fixture'][0].installPath
    const copy = vi.spyOn(fs.promises, 'copyFile').mockImplementationOnce(() => {
      throw new Error('Synthetic cache copy failure')
    })
    const failed = await refresh()
    expect(failed.ok).toBe(false)
    expect(failed.results[0]?.error).toContain('cache')
    expect(fs.readFileSync(installed, 'utf8')).toBe(before)
    expect(fs.readFileSync(path.join(oldCache, 'payload.txt'), 'utf8')).toBe('old installed bytes')
    copy.mockRestore()
    expect((await refresh()).ok).toBe(true)
    const entry = readInstalled().plugins['synthetic@fixture'][0]
    expect(entry.version).toBe('2.0.0')
    expect(fs.readFileSync(path.join(entry.installPath, 'payload.txt'), 'utf8')).toBe('new source bytes')
  })
  describe('after a repaired cache has been published', () => {
    let reload: ReturnType<typeof vi.fn<() => Promise<void>>>
    beforeEach(async () => {
      reload = vi.fn(async () => {
        expect(readInstalled().plugins['synthetic@fixture'][0].version).toBe('2.0.0')
      })
      expect((await refresh(undefined, reload)).ok).toBe(true)
    })
    it('reloads only after publication and does not reload again on an unchanged launch', async () => {
      expect(reload).toHaveBeenCalledOnce()
      expect((await refresh(undefined, reload)).ok).toBe(true)
      expect(reload).toHaveBeenCalledOnce()
    })
  })
  it('does not recopy an installed cache already stamped with the same source revision', async () => {
    await refresh()
    const copy = vi.spyOn(fs.promises, 'copyFile')
    const again = await refresh()
    expect(again.ok).toBe(true)
    expect(again.results[0]?.changed).toBe(false)
    expect(copy).not.toHaveBeenCalled()
  })
  it('does not overwrite installed data on a failed pull', async () => {
    fixture.failingPull = true
    const before = fs.readFileSync(installed, 'utf8')
    expect((await refresh()).ok).toBe(false)
    expect(fs.readFileSync(installed, 'utf8')).toBe(before)
  })
  it('preserves a missing sub-clone', async () => {
    fs.renameSync(source, path.join(root, 'absent-source'))
    const before = fs.readFileSync(installed, 'utf8')
    await refresh()
    expect(fs.readFileSync(installed, 'utf8')).toBe(before)
  })
  it('continues independent marketplaces after cache failure', async () => {
    const known = path.join(plugins, 'known_marketplaces.json')
    const data = JSON.parse(fs.readFileSync(known, 'utf8'))
    const second = path.join(root, 'second-market')
    fs.mkdirSync(second)
    data.second = { installLocation: second, source: { source: 'git' } }
    fs.writeFileSync(known, JSON.stringify(data))
    vi.spyOn(fs.promises, 'copyFile').mockImplementationOnce(() => {
      throw new Error('Synthetic cache failure')
    })
    const sweep = await refresh()
    expect(sweep.results.map((x) => [x.name, x.ok])).toEqual([
      ['fixture', false],
      ['second', true],
    ])
  })
})

describe.each([{ autoUpdate: false }, { git: false }, { directory: true }, { installed: false }])(
  'startup exclusion %j',
  (options) => {
    beforeEach(() => setup(options))
    it('preserves exclusions without phantom installs', async () => {
      const before = fs.readFileSync(installed, 'utf8')
      await refresh()
      expect(fs.readFileSync(installed, 'utf8')).toBe(before)
    })
  },
)
