// The sources of a marketplace, against real Git repositories.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { marketplaceEntries, pluginSource, presentPluginDir, resolvePluginSource } from './source'
import { updateInstalledSources } from './sub-clone'

// Real Git processes: their duration is the machine's load.
vi.setConfig({ testTimeout: 60_000 })

let root = '', market = '', repository = ''
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args],
  { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
function put(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
function commit(files: Record<string, string>): string {
  for (const [name, text] of Object.entries(files)) put(path.join(repository, name), text)
  git(repository, 'add', '-A')
  git(repository, 'commit', '-qm', 'change')
  return git(repository, 'rev-parse', 'HEAD')
}
const url = () => 'file:///' + repository.replaceAll('\\', '/').replace(/^\//, '')
const read = (dir: string | null, name: string) => fs.readFileSync(path.join(dir!, name), 'utf8')

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-source-'))
  market = path.join(root, 'market')
  repository = path.join(root, 'repository')
  fs.mkdirSync(market)
  fs.mkdirSync(repository)
  git(repository, 'init', '-q', '-b', 'main')
  vi.spyOn(os, 'homedir').mockReturnValue(root)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})

describe('a plugin in a folder of a shared repository', () => {
  const entry = (more = {}) => ({ name: 'tool', source: { source: 'git-subdir', url: url(), path: 'plugins/tool', ...more } })

  it('is that folder, not the marketplace, and nothing else is written', async () => {
    const sha = commit({ 'plugins/tool/skills/a/SKILL.md': 'tool', 'plugins/other/big.txt': 'other' })
    const { dir, revision } = await resolvePluginSource(entry(), 'fixture', market)
    expect(revision).toBe(sha)
    expect(read(dir, 'skills/a/SKILL.md')).toBe('tool')
    expect(fs.existsSync(path.join(market, 'plugins/tool/plugins/other'))).toBe(false)
  })

  it('names the folder the repository does not have', async () => {
    commit({ 'readme.md': 'x' })
    expect(await resolvePluginSource(entry(), 'fixture', market)).toMatchObject({ dir: null, error: 'The repository has no folder plugins/tool' })
  })

  it.each(['../outside', '/', 'a/../../b', 'C:/x', '-x', ''])('refuses the folder %j', folder => {
    expect(pluginSource(entry({ path: folder }), market).kind).toBe('unavailable')
  })
})

describe('a pinned plugin', () => {
  it('is installed at the pinned commit and follows the pin, not the branch', async () => {
    const first = commit({ 'a.txt': 'approved' })
    commit({ 'a.txt': 'not reviewed' })
    const entry = (sha: string) => ({ name: 'tool', source: { source: 'url', url: url(), ref: 'main', sha } })
    const installed = await resolvePluginSource(entry(first), 'fixture', market)
    expect([installed.revision, read(installed.dir, 'a.txt')]).toEqual([first, 'approved'])
    const next = commit({ 'a.txt': 'approved later' })
    commit({ 'a.txt': 'newest' })
    expect(read((await resolvePluginSource(entry(next), 'fixture', market)).dir, 'a.txt')).toBe('approved later')
  })

  it('moves a copy an earlier version left at the newest commit back to the pin', async () => {
    const pinned = commit({ 'a.txt': 'approved' })
    commit({ 'a.txt': 'newest' })
    git(root, 'clone', '-q', '--depth=1', url(), path.join(market, 'plugins', 'tool'))
    const source = { name: 'tool', source: { source: 'url', url: url(), sha: pinned } }
    expect(read((await resolvePluginSource(source, 'fixture', market)).dir, 'a.txt')).toBe('approved')
  })

  it('is not replaced by the newest commit when the pin is unreadable or gone', async () => {
    commit({ 'a.txt': 'newest' })
    for (const sha of ['main', '', 'f'.repeat(40)]) {
      const result = await resolvePluginSource({ name: 'tool', source: { source: 'url', url: url(), sha } }, 'fixture', market)
      expect(result.dir).toBeNull()
      expect(result.error).toBeTruthy()
    }
    expect(fs.existsSync(path.join(market, 'plugins', 'tool'))).toBe(false)
  })
})

it('follows the branch of a plugin without a pin', async () => {
  commit({ 'a.txt': 'one' })
  const entry = { name: 'tool', source: { source: 'git', url: url() } }
  expect(read((await resolvePluginSource(entry, 'fixture', market)).dir, 'a.txt')).toBe('one')
  commit({ 'a.txt': 'two' })
  expect(read((await resolvePluginSource(entry, 'fixture', market)).dir, 'a.txt')).toBe('two')
})

it('says which source type it cannot download instead of taking the marketplace folder', async () => {
  const entry = { name: 'tool', source: { source: 'npm', package: 'tool' } }
  expect(presentPluginDir(entry, 'fixture', market)).toBeNull()
  expect(await resolvePluginSource(entry, 'fixture', market)).toMatchObject({ dir: null, error: expect.stringContaining('"npm"') })
})

it('completes bare folder names and keeps the marketplace inside its folder', () => {
  put(path.join(market, 'plugins/tool/a.txt'), 'x')
  const [entry, second] = marketplaceEntries({ metadata: { pluginRoot: './plugins' },
    plugins: [{ name: 'tool', source: 'tool' }, { name: 'up', source: '../repository' }, { name: 'tool', source: 'again' }] })
  expect(presentPluginDir(entry, 'fixture', market)).toBe(path.join(market, 'plugins', 'tool'))
  expect(pluginSource(second, market).kind).toBe('unavailable')
})

it('updates installed plugins only, by the version of their own folder', async () => {
  repository = market
  git(market, 'init', '-q', '-b', 'main')
  const list = { plugins: ['mine', 'other'].map(name => ({ name, source: './' + name })) }
  commit({ '.claude-plugin/marketplace.json': JSON.stringify(list), 'mine/a.txt': '1', 'other/a.txt': '1' })
  put(path.join(root, '.kbridge/plugins/installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'mine@fixture': [{ installPath: root }] } }))
  const [before, ...rest] = await updateInstalledSources(market, 'fixture')
  expect(rest).toEqual([])
  expect(before).toMatchObject({ pluginName: 'mine', ok: true, dir: path.join(market, 'mine') })
  commit({ 'other/a.txt': '2' })
  expect((await updateInstalledSources(market, 'fixture'))[0]!.revision).toBe(before!.revision)
  commit({ 'mine/a.txt': '2' })
  expect((await updateInstalledSources(market, 'fixture'))[0]!.revision).not.toBe(before!.revision)
})

it('does not ask the repository again when the installed copy is the pinned commit', async () => {
  const sha = commit({ 'a.txt': 'approved' })
  put(path.join(market, '.claude-plugin/marketplace.json'), JSON.stringify({ plugins: [{ name: 'tool', source: { source: 'url', url: url(), sha } }] }))
  const installed = (sourceRevision?: string) => put(path.join(root, '.kbridge/plugins/installed_plugins.json'),
    JSON.stringify({ version: 2, plugins: { 'tool@fixture': [{ installPath: root, sourceRevision }] } }))
  installed(sha)
  expect(await updateInstalledSources(market, 'fixture')).toEqual([{ pluginName: 'tool', ok: true, skipped: 'current' }])
  expect(fs.existsSync(path.join(market, 'plugins'))).toBe(false)
  installed()
  expect(await updateInstalledSources(market, 'fixture')).toMatchObject([{ ok: true, revision: sha }])
})

it('leaves a plugin of Claude Code to Claude Code', async () => {
  put(path.join(market, '.claude-plugin/marketplace.json'), JSON.stringify({ plugins: [{ name: 'tool', source: { source: 'url', url: url() } }] }))
  put(path.join(root, '.claude/plugins/installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'tool@fixture': [{ installPath: root }] } }))
  expect(await updateInstalledSources(market, 'fixture')).toEqual([{ pluginName: 'tool', ok: true, skipped: 'read-only' }])
  expect(fs.existsSync(path.join(market, 'plugins'))).toBe(false)
})
