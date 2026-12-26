// Real Git over repositories of this folder, behind an invented https address.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { beforeEach, expect, it, vi } from 'vitest'
import { runGit } from '../lib/git-async'
import { cloneMarketplace } from '../marketplace/clone'
import type { ExtensionReview } from '@kamin/bridge-contracts/extension-review'
import { testHome } from '../sources/home.test-support'
import { ExtensionOperations } from './operations'
import { ReceivedFolders } from './received-folder'
import { repositoryOf } from './repository'
import { Extensions } from './service'

vi.mock('@kaminide/host-compat', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../hooks/emit-bridge-event', () => ({ emitBridgeHookEvent: () => {} }))
vi.setConfig({ testTimeout: 60_000 })

const HOST = 'https://git.example.invalid/'
const home = testHome()
let operations: ExtensionOperations
const git = (repo: string, ...args: string[]) =>
  runGit(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], { cwd: home.at(`repos/${repo}`), timeoutMs: 30_000 })

/** A commit with these files, in a new repository when there is none. */
async function commit(repo: string, files: Record<string, string | object>): Promise<string> {
  if (!fs.existsSync(home.at(`repos/${repo}`))) {
    fs.mkdirSync(home.at(`repos/${repo}`), { recursive: true })
    await git(repo, 'init', '--quiet', '--initial-branch=main')
  }
  for (const [file, text] of Object.entries(files)) home.put(`repos/${repo}/${file}`, text)
  await git(repo, 'add', '.')
  await git(repo, 'commit', '--quiet', '-m', 'next')
  return (await git(repo, 'rev-parse', 'HEAD')).stdout.trim()
}
const plugin = (version: string, name = 'lint') => ({ '.claude-plugin/plugin.json': { name, version } })
const rows = () => home.json('.kbridge/plugins/installed_plugins.json').plugins
const left = () => fs.readdirSync(home.at('.kbridge/.received'))

beforeEach(() => {
  // A template of the person whose hook would tell that it ran.
  home.put('template/hooks/post-checkout', `#!/bin/sh\necho ran > "${home.at('hook-ran').replaceAll('\\', '/')}"\n`)
  fs.chmodSync(home.at('template/hooks/post-checkout'), 0o755)
  home.put('gitconfig', [
    `[url "${pathToFileURL(home.at('repos')).href}/"]`, `\tinsteadOf = ${HOST}`, '[protocol "file"]', '\tallow = always',
    '[init]', `\ttemplateDir = ${home.at('template').replaceAll('\\', '/')}`, '[core]', '\tautocrlf = false', '',
  ].join('\n'))
  vi.stubEnv('GIT_CONFIG_GLOBAL', home.at('gitconfig'))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  const connectors = { getServers: () => [], initAll: async () => {}, testServer: async () => ({ ok: true, tools: [] }) } as any
  const folder = () => null
  operations = new ExtensionOperations({
    extensions: new Extensions({ folder, connectors, report: async () => ({ report: null, error: null }), announce: () => {} }),
    received: new ReceivedFolders(), folder, connectors, restartPlugins: async () => {}, connected: () => false, sync: async () => ({ ok: true }),
  })
  return () => vi.unstubAllEnvs()
})

it('installs a plugin of a repository, remembers where it is from and updates it with its switch', async () => {
  const first = await commit('lint', plugin('1.0.0'))
  fs.rmSync(home.at('hook-ran'), { force: true })
  const percents: number[] = []
  const { item } = await operations.install({ git: `${HOST}lint` }, {}, (percent) => percents.push(percent))
  expect(item).toMatchObject({ id: 'plugin/lint@local', version: '1.0.0', enabled: true, repository: { git: `${HOST}lint`, commit: first } })
  expect(percents.at(-1)).toBe(100)
  expect(rows()['lint@local'][0]).toMatchObject({ sourceRevision: first, repository: { git: `${HOST}lint` } })
  expect(fs.existsSync(home.at('hook-ran'))).toBe(false)

  await operations.disable('plugin/lint@local')
  const files = rows()['lint@local'][0].installPath
  expect(await operations.update('plugin/lint@local')).toMatchObject({ unchanged: true, item: { version: '1.0.0', enabled: false } })
  expect(rows()['lint@local'][0].installPath).toBe(files)
  const second = await commit('lint', plugin('2.0.0', 'renamed'))
  const newer = await operations.update('plugin/lint@local')
  expect(newer.item).toMatchObject({ version: '2.0.0', enabled: false, repository: { commit: second } })
  expect(newer).not.toHaveProperty('unchanged')
  expect(Object.keys(rows())).toEqual(['lint@local'])
  await expect(operations.install({ git: `${HOST}lint`, ref: first })).rejects.toMatchObject({ code: 'EXTENSION_EXISTS' })
  expect((await operations.install({ git: `${HOST}lint`, ref: first }, { replace: true })).item).toMatchObject({ version: '1.0.0', repository: { ref: first } })
  // A commit does not get newer.
  expect((await operations.update('plugin/lint@local')).item).toMatchObject({ version: '1.0.0' })
  expect(left()).toEqual([])
})

it('runs a script of a plugin with the dependencies that its repository holds', async () => {
  await commit('lint', { ...plugin('1.0.0'), 'hooks/run.js': 'process.stdout.write(require("dep"))', 'node_modules/dep/index.js': 'module.exports = "found"' })
  await operations.install({ git: `${HOST}lint` })
  const script = path.join(rows()['lint@local'][0].installPath, 'hooks/run.js')
  expect(execFileSync(process.execPath, [script], { encoding: 'utf8' })).toBe('found')
})

it('takes one folder of a repository, a branch and a skill', async () => {
  await commit('many', { 'skills/tidy/SKILL.md': '---\ndescription: Cleans\n---\n', 'skills/tidy/more.md': 'm', 'plugins/lint/commands/check.md': 'Check', 'big.txt': 'x' })
  await git('many', 'branch', 'old')
  await commit('many', { 'skills/tidy/SKILL.md': '---\ndescription: Newer\n---\n' })
  const { item } = await operations.install({ git: `${HOST}many`, path: 'skills/tidy', ref: 'old' })
  expect(item).toMatchObject({ id: 'skill/tidy', description: 'Cleans' })
  expect(fs.readdirSync(home.at('.kbridge/skills/tidy')).sort()).toEqual(['SKILL.md', 'more.md'])
  expect((await operations.install({ git: `${HOST}many`, path: './plugins/lint/' })).item)
    .toMatchObject({ id: 'plugin/lint@local', repository: { git: `${HOST}many`, path: 'plugins/lint' } })
  await expect(operations.install({ git: `${HOST}many`, path: 'none' })).rejects.toThrow('The repository has no folder none.')
  await expect(operations.install({ git: `${HOST}many`, path: '../out' })).rejects.toThrow('Invalid plugin folder')
  await expect(operations.install({ git: `${HOST}many`, ref: 'gone' })).rejects.toThrow(/^The repository was not downloaded\. fatal: .*gone/)
  await expect(operations.install({ git: `${HOST}absent` })).rejects.toThrow('The repository was not downloaded.')
  expect(left()).toEqual([])
})

it.skipIf(process.platform === 'win32')('replaces links by their files and takes none that lead out of the repository', async () => {
  home.put('secret.txt', 'secret')
  await commit('linked', { 'SKILL.md': 'Do', 'shared/notes.md': 'notes' })
  fs.symlinkSync('shared/notes.md', home.at('repos/linked/notes.md'))
  fs.symlinkSync(home.at('secret.txt'), home.at('repos/linked/secret.txt'))
  fs.symlinkSync(home.at('.'), home.at('repos/linked/everything'))
  await commit('linked', {})
  await operations.install({ git: `${HOST}linked` })
  const skill = home.at('.kbridge/skills/linked')
  expect(fs.readdirSync(skill).sort()).toEqual(['SKILL.md', 'notes.md', 'shared'])
  expect(fs.lstatSync(path.join(skill, 'notes.md')).isFile()).toBe(true)
  await expect(operations.install({ git: `${HOST}linked`, path: 'everything' })).rejects.toThrow('The repository has no folder everything.')
})

it('takes https addresses only, without anything secret in them', () => {
  for (const address of ['git@example.invalid:a/b.git', 'ssh://example.invalid/a', 'http://example.invalid/a', 'file:///etc', 'owner/repo', '--upload-pack=x', '']) {
    expect(() => repositoryOf({ git: address })).toThrow('Give the https address')
  }
  for (const address of ['https://me:token@example.invalid/a', 'https://token@example.invalid/a', 'https://example.invalid/a?token=1']) {
    expect(() => repositoryOf({ git: address })).toThrow('Leave names, tokens')
  }
  expect(() => repositoryOf({ git: `${HOST}a`, ref: '--upload-pack=x' })).toThrow('Invalid plugin branch or tag')
  expect(repositoryOf({ git: ` ${HOST}a.git `, path: 'x/../y' }).place).toEqual({ git: `${HOST}a.git`, path: 'y' })
})

it('keeps the name of plugins without a marketplace for them', async () => {
  await expect(cloneMarketplace({ name: 'local', rawInput: home.at('.') })).rejects.toThrow('The name "local" stands for')
})

it('installs and updates for an agent the very commit that the person was shown', async () => {
  const first = await commit('lint', plugin('1.0.0'))
  const shown: Array<{ source?: string; before?: string; version?: string }> = []
  let answer: () => void | Promise<void> = () => {}
  const approve = async (review: ExtensionReview) => { shown.push(review); await answer() }
  // The repository moves on while the card is open.
  answer = async () => { await commit('lint', plugin('1.1.0')) }
  await operations.install({ git: `${HOST}lint` }, {}, undefined, approve)
  expect(shown).toMatchObject([{ action: 'install', version: '1.0.0', source: `${HOST}lint, commit ${first.slice(0, 12)}` }])
  expect(rows()['lint@local'][0]).toMatchObject({ version: '1.0.0', sourceRevision: first })

  answer = () => { throw new Error('User denied permission') }
  await expect(operations.update('plugin/lint@local', undefined, approve)).rejects.toThrow('User denied permission')
  expect(shown[1]).toMatchObject({ action: 'update', before: '1.0.0', version: '1.1.0' })
  expect(rows()['lint@local'][0]).toMatchObject({ version: '1.0.0', sourceRevision: first })
  answer = () => {}
  await operations.update('plugin/lint@local', undefined, approve)
  expect(rows()['lint@local'][0].version).toBe('1.1.0')
  // The newest commit is there: nobody is asked.
  await operations.update('plugin/lint@local', undefined, approve)
  expect(shown).toHaveLength(3)
  expect(left()).toEqual([])
})
