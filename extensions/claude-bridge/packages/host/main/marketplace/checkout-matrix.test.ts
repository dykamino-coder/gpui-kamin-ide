// INC-2026-0040: marketplace files once disappeared from a user's disk. Every
// operation Bridge runs on a checkout goes through real Git here, over files
// Git does not track (a marker, an ignored plugin source) and an installed copy.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runGit } from '../lib/git-async'
import { cloneMarketplace } from './clone'
import { refreshAllMarketplaces } from './refresh'
import { removeMarketplace } from './remove'

const fixture = vi.hoisted(() => ({ home: '' }))
vi.mock('os', async original => {
  const actual = await original<typeof import('node:os')>()
  return { ...actual, default: { ...actual, homedir: () => fixture.home } }
})
vi.mock('../hooks/emit-bridge-event', () => ({ emitBridgeHookEvent: vi.fn() }))

let root = ''
const HOST = 'https://market.example.invalid/'
const at = (...parts: string[]): string => path.join(root, ...parts)
const checkout = (): string => at('.kbridge', 'plugins', 'marketplaces', 'sample')
const installed = (): string => at('.kbridge', 'plugins', 'cache', 'sample', 'demo', '1.0.0')
const git = (args: string[], cwd: string) =>
  runGit(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], { cwd, timeoutMs: 30_000 })
const put = (file: string, bytes: string): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, bytes)
}
/** Every file below `dir` outside .git, with its bytes. */
const files = (dir: string): Record<string, string> =>
  Object.fromEntries(
    fs.readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter(e => e.isFile())
      .map(e => path.join(e.parentPath, e.name))
      .filter(f => !path.relative(dir, f).split(path.sep).includes('.git'))
      .sort()
      .map(f => [path.relative(dir, f).replaceAll('\\', '/'), fs.readFileSync(f, 'utf8')]),
  )

async function commit(repo: string, listing: string): Promise<void> {
  put(at(repo, 'listing.txt'), listing)
  await git(['add', '.'], at(repo))
  await git(['commit', '-m', listing], at(repo))
}
async function origin(repo: string, listing: string): Promise<void> {
  fs.mkdirSync(at(repo))
  await git(['init', '--initial-branch=main'], at(repo))
  put(at(repo, '.gitignore'), 'plugins/\n')
  put(at(repo, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name: 'sample', plugins: [] }))
  await commit(repo, listing)
}
/** A registered checkout holding what a user and Bridge add to it, plus an installed copy. */
async function cloned(): Promise<void> {
  await cloneMarketplace({ name: 'sample', rawInput: HOST + 'one' })
  put(path.join(checkout(), 'user-marker.txt'), 'untracked')
  put(path.join(checkout(), 'plugins', 'demo', 'source.js'), 'ignored source')
  put(path.join(installed(), 'payload.txt'), 'installed bytes')
}
const kept = (listing: string): Record<string, string> => ({
  '.claude-plugin/marketplace.json': '{"name":"sample","plugins":[]}',
  '.gitignore': 'plugins/\n',
  'listing.txt': listing,
  'plugins/demo/source.js': 'ignored source',
  'user-marker.txt': 'untracked',
})
const expectKept = (listing: string): void => {
  expect(files(checkout())).toEqual(kept(listing))
  expect(files(installed())).toEqual({ 'payload.txt': 'installed bytes' })
}

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'inc-0040-git-'))
  fixture.home = root
  // Git resolves the invented host to local repositories, and reads no user configuration.
  put(at('gitconfig'), '[core]\n\tautocrlf = false\n')
  vi.stubEnv('GIT_CONFIG_GLOBAL', at('gitconfig'))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  vi.stubEnv('GIT_CONFIG_COUNT', '1')
  vi.stubEnv('GIT_CONFIG_KEY_0', `url.${pathToFileURL(root).href}/.insteadOf`)
  vi.stubEnv('GIT_CONFIG_VALUE_0', HOST)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  await origin('one', 'first')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  const resolved = path.resolve(root)
  if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('inc-0040-git-')) throw new Error('Unexpected fixture cleanup path')
  fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
})

// Real Git processes: their duration is the machine's load; each call keeps its own bound.
describe('a refresh keeps what Git does not own', { timeout: 0 }, () => {
  it('through a pull that changes files and one that changes nothing', async () => {
    await cloned()
    expect((await refreshAllMarketplaces()).results).toEqual([{ name: 'sample', ok: true, changed: false }])
    expectKept('first')
    await commit('one', 'second')
    expect((await refreshAllMarketplaces()).results).toEqual([{ name: 'sample', ok: true, changed: true }])
    expectKept('second')
  })

  it('when the repository was made anew, with no history in common', async () => {
    await cloned()
    await origin('two', 'another marketplace')
    await git(['remote', 'set-url', 'origin', HOST + 'two'], checkout())
    expect((await refreshAllMarketplaces()).results).toEqual([{ name: 'sample', ok: true, changed: true }])
    expectKept('another marketplace')
  })

  it('when the pull fails: origin gone, a tracked file edited, also where the history was replaced', async () => {
    await cloned()
    await commit('one', 'second')
    const origins = { gone: 'missing', edited: 'one', replaced: 'two' }
    await origin('two', 'another marketplace')
    for (const [why, repo] of Object.entries(origins)) {
      await git(['remote', 'set-url', 'origin', HOST + repo], checkout())
      if (why === 'edited') put(path.join(checkout(), 'listing.txt'), 'my edit')
      const sweep = await refreshAllMarketplaces()
      expect(sweep.ok, why).toBe(false)
      expect(sweep.results[0]!.error, why).toContain('git pull failed')
      expectKept(why === 'gone' ? 'first' : 'my edit')
    }
  })
})

describe('adding a marketplace never clears the place it wants', { timeout: 0 }, () => {
  it.each<[string, () => Promise<unknown> | void]>([
    ['an empty folder', () => { fs.mkdirSync(checkout(), { recursive: true }) }],
    ['a folder with files', () => { put(path.join(checkout(), 'notes.txt'), 'keep') }],
    ['another Git checkout', async () => {
      fs.mkdirSync(path.dirname(checkout()), { recursive: true })
      await git(['clone', HOST + 'one', checkout()], root)
      put(path.join(checkout(), 'notes.txt'), 'keep')
    }],
  ])('%s', async (_name, prepare) => {
    await prepare()
    const before = files(checkout())
    await expect(cloneMarketplace({ name: 'sample', rawInput: HOST + 'one' })).rejects.toThrow('already exists')
    expect(files(checkout())).toEqual(before)
    expect(fs.readdirSync(path.dirname(checkout()))).toEqual(['sample'])
  })

  it('a failed clone leaves nothing behind and registers nothing; the next one works', async () => {
    await expect(cloneMarketplace({ name: 'sample', rawInput: HOST + 'missing' })).rejects.toThrow('git clone failed')
    expect(fs.readdirSync(path.dirname(checkout()))).toEqual([])
    expect(await refreshAllMarketplaces()).toEqual({ ok: true, results: [] })
    await cloneMarketplace({ name: 'sample', rawInput: HOST + 'one' })
    expect(files(checkout())['listing.txt']).toBe('first')
  })
})

it('only an explicit removal deletes a checkout, and never the folder a user registered', async () => {
  await cloned()
  await cloneMarketplace({ name: 'folder', rawInput: at('one') })
  await removeMarketplace('folder')
  expect(files(at('one'))['listing.txt']).toBe('first')
  expectKept('first')
  await removeMarketplace('sample')
  expect(fs.existsSync(checkout())).toBe(false)
}, 0)