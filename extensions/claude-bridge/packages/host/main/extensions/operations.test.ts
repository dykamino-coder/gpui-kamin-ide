import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import type { ExternalMcpServerConfig, ExternalMcpServerInfo } from '@kamin/bridge-contracts/types'
import { scanAgents } from '../components/agents'
import { scanSkills } from '../components/skills'
import { testHome } from '../sources/home.test-support'
import * as homeSync from '../sync/home-sync'
import { readEntrypointMd } from '../sync/sync-client'
import { switchedOff } from '../components/switched-off'
import { ExtensionOperations } from './operations'
import { ReceivedFolders } from './received-folder'
import { Extensions } from './service'

vi.mock('@kaminide/host-compat', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../hooks/emit-bridge-event', () => ({ emitBridgeHookEvent: () => {} }))

const home = testHome()
let servers: ExternalMcpServerInfo[]
let connected: boolean
const sync = vi.fn(async (): Promise<{ ok: boolean; error?: string }> => ({ ok: true }))
const restartPlugins = vi.fn(async () => {})
const connectors = {
  getServers: () => servers,
  initAll: async () => {},
  testServer: vi.fn(async (id: string) => {
    const server = servers.find((one) => one.id === id)!
    Object.assign(server, server.command === 'missing' ? { status: 'error', error: 'spawn missing ENOENT' } : { status: 'connected' })
    return { ok: true, tools: [] }
  }),
  addServer: async (config: Omit<ExternalMcpServerConfig, 'id'>) => {
    const server: ExternalMcpServerInfo = { ...config, id: `id-${config.name}`, sourceType: 'user', status: 'disconnected', tools: [] }
    servers.push(server)
    return server
  },
  updateServer: async (id: string, patch: object) => Object.assign(servers.find((one) => one.id === id)!, patch),
  removeServer: async (id: string) => { servers = servers.filter((one) => one.id !== id) },
  toggleServer: async (id: string, enabled: boolean) => { servers.find((one) => one.id === id)!.enabled = enabled },
}
let received: ReceivedFolders
let operations: ExtensionOperations

beforeEach(() => {
  servers = []
  connected = true
  for (const mock of [sync, restartPlugins, connectors.testServer]) mock.mockClear()
  const folder = () => home.at('site')
  const extensions = new Extensions({ folder, connectors, report: async () => ({ report: null, error: null }), announce: () => {} })
  received = new ReceivedFolders()
  operations = new ExtensionOperations({ extensions, received, folder, connectors, restartPlugins, connected: () => connected, sync })
})

/** A marketplace of one folder with these plugins. */
function market(plugins: Record<string, object>) {
  for (const [name, manifest] of Object.entries(plugins)) home.put(`market/plugins/${name}/.claude-plugin/plugin.json`, { name, version: '1.0.0', ...manifest })
  home.put('market/.claude-plugin/marketplace.json', { name: 'shop', plugins: Object.keys(plugins).map((name) => ({ name, source: `./plugins/${name}` })) })
  home.put('.kbridge/plugins/known_marketplaces.json', { shop: { installLocation: home.at('market'), source: { source: 'directory', path: home.at('market') } } })
}
const sent = async (kind: 'skills' | 'agents' | 'commands') =>
  Object.keys(await readEntrypointMd(home.at(`.kbridge/${kind}`), kind, undefined, undefined, undefined, switchedOff()))

it('installs a plugin, updates it with its switch and removes it', async () => {
  market({ lint: {} })
  const installed = await operations.install({ marketplace: 'shop', name: 'lint' })
  expect(installed).toMatchObject({ item: { id: 'plugin/lint@shop', enabled: true, version: '1.0.0' }, server: { state: 'accepted' } })
  expect([sync.mock.calls.length, restartPlugins.mock.calls.length]).toEqual([1, 1])
  expect((await operations.disable('plugin/lint@shop')).item).toMatchObject({ enabled: false })

  market({ lint: { version: '2.0.0' } })
  expect((await operations.update('plugin/lint@shop')).item).toMatchObject({ enabled: false, version: '2.0.0' })
  expect((await operations.install({ marketplace: 'shop', name: 'lint' })).item).toMatchObject({ enabled: false })
  expect((await operations.enable('plugin/lint@shop')).item).toMatchObject({ enabled: true })
  expect((await operations.remove('plugin/lint@shop')).item).toBeNull()
})

const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false', ...args], { stdio: 'pipe' })

it('says so also for a plugin in a folder of a Git marketplace, whose revision only the refresh knows', async () => {
  market({ lint: {} })
  const [origin, clone] = [home.at('market'), home.at('clone')]
  const commit = () => { git('-C', origin, 'add', '.'); git('-C', origin, 'commit', '-qm', 'next') }
  git('init', '-q', origin)
  commit()
  git('clone', '-q', origin, clone)
  home.put('.kbridge/plugins/known_marketplaces.json', { shop: { installLocation: clone, source: { source: 'git', url: 'https://127.0.0.1:1/shop.git' } } })
  await operations.install({ marketplace: 'shop', name: 'lint' })
  const row = () => home.json('.kbridge/plugins/installed_plugins.json').plugins['lint@shop'][0]
  const { installPath } = row()
  for (let click = 0; click < 2; click++) expect(await operations.update('plugin/lint@shop')).toMatchObject({ unchanged: true, item: { version: '1.0.0' } })
  expect(row()).toMatchObject({ installPath, sourceRevision: expect.stringMatching(/^[a-f0-9]{40}$/) })
  expect(fs.readdirSync(home.at('.kbridge/plugins/cache/shop/lint'))).toHaveLength(1)

  home.put('market/plugins/lint/commands/fix.md', 'Fix it')
  commit()
  expect(await operations.update('plugin/lint@shop')).not.toHaveProperty('unchanged')
  expect(row().installPath).not.toBe(installPath)
}, 60_000)

it('says when an update found nothing newer, and copies nothing then', async () => {
  market({ lint: {} })
  await operations.install({ marketplace: 'shop', name: 'lint' })
  const copies = () => fs.readdirSync(home.at('.kbridge/plugins/cache/shop/lint'))
  const before = copies()
  expect(await operations.update('plugin/lint@shop')).toMatchObject({ unchanged: true, item: { version: '1.0.0' } })
  expect(copies()).toEqual(before)
  for (const change of [
    () => home.put('market/plugins/lint/commands/fix.md', 'Fix it'),
    () => home.put('market/plugins/lint/commands/fix.md', 'Fix is'),
    () => fs.rmSync(home.at('market/plugins/lint/commands/fix.md')),
    () => fs.rmSync(home.json('.kbridge/plugins/installed_plugins.json').plugins['lint@shop'][0].installPath, { recursive: true }),
  ]) {
    change()
    expect(await operations.update('plugin/lint@shop')).not.toHaveProperty('unchanged')
    expect(await operations.update('plugin/lint@shop')).toMatchObject({ unchanged: true })
  }
})

it('updates a plugin also when the source of another one of its marketplace fails', async () => {
  market({ lint: {} })
  await operations.install({ marketplace: 'shop', name: 'lint' })
  const listed = home.json('market/.claude-plugin/marketplace.json')
  home.put('market/.claude-plugin/marketplace.json', { ...listed, plugins: [...listed.plugins, { name: 'gone', source: { source: 'url', url: 'https://127.0.0.1:1/gone.git' } }] })
  const registry = home.json('.kbridge/plugins/installed_plugins.json')
  home.put('.kbridge/plugins/installed_plugins.json', { ...registry, plugins: { ...registry.plugins, 'gone@shop': registry.plugins['lint@shop'] } })
  home.put('market/plugins/lint/.claude-plugin/plugin.json', { name: 'lint', version: '2.0.0' })
  git('init', '-q', home.at('market'))
  git('-C', home.at('market'), 'add', '.')
  git('-C', home.at('market'), 'commit', '-qm', 'one')
  git('clone', '-q', home.at('market'), home.at('clone'))
  home.put('.kbridge/plugins/known_marketplaces.json', { shop: { installLocation: home.at('clone'), source: { source: 'git', url: 'https://127.0.0.1:1/shop.git' } } })
  expect((await operations.update('plugin/lint@shop')).item).toMatchObject({ version: '2.0.0' })
  await expect(operations.update('plugin/gone@shop')).rejects.toThrow()
})

it('keeps both of two installs at once', async () => {
  market({ lint: {}, base: {} })
  const both = await Promise.all(['lint', 'base'].map((name) => operations.install({ marketplace: 'shop', name })))
  expect(both.map(({ item }) => item?.enabled)).toEqual([true, true])
  expect(Object.keys(home.json('.kbridge/plugins/installed_plugins.json').plugins)).toEqual(['lint@shop', 'base@shop'])
  await expect(operations.install({ marketplace: 'shop', name: 'none' })).rejects.toThrow()
  expect((await operations.disable('plugin/base@shop')).item).toMatchObject({ enabled: false })
})

it('leaves what the person has alone until it is told to replace it', async () => {
  home.put('.kbridge/skills/tidy/notes.md', 'mine')
  home.put('.kbridge/skills/tidy/SKILL.md', 'mine')
  home.put('.kbridge/agents/critic.md', 'mine')
  home.put('.kbridge/commands/git/undo.md', 'mine')
  connectors.addServer({ name: 'db', type: 'stdio', command: 'mine', enabled: true })
  const sources = {
    'skill/tidy': { skill: { name: 'Tidy', text: 'New' } }, 'agent/critic': { agent: { name: 'critic', text: 'New' } },
    'command/git/undo': { command: { name: 'git/undo', text: 'New' } }, 'connector/db': { connector: { name: 'db', type: 'stdio' as const, command: 'new' } },
  }
  for (const [id, source] of Object.entries(sources)) {
    await expect(operations.install(source)).rejects.toMatchObject({ code: 'EXTENSION_EXISTS', message: `There is already ${id}; pass replace: true to put this in its place.` })
  }
  for (const file of ['skills/tidy/notes.md', 'skills/tidy/SKILL.md', 'agents/critic.md', 'commands/git/undo.md']) expect(home.text(`.kbridge/${file}`)).toBe('mine')
  expect(servers[0]!.command).toBe('mine')
  expect(sync).not.toHaveBeenCalled()

  for (const [id, source] of Object.entries(sources)) expect((await operations.install(source, { replace: true })).item).toMatchObject({ id })
  expect(fs.readdirSync(home.at('.kbridge/skills/tidy'))).toEqual(['SKILL.md'])
  expect(home.text('.kbridge/commands/git/undo.md').trim()).toBe('New')
  expect(servers.map(({ command }) => command)).toEqual(['new'])
})

it('writes a skill, an agent and a command', async () => {
  expect((await operations.install({ skill: { name: 'Tidy', text: 'Clean up' } })).item).toMatchObject({ id: 'skill/tidy', name: 'tidy', description: 'Clean up' })
  expect((await operations.install({ agent: { name: 'critic', text: 'Judge' } })).item).toMatchObject({ id: 'agent/critic' })
  expect((await operations.install({ command: { name: 'git/undo', text: 'Undo' } })).item).toMatchObject({ id: 'command/git/undo' })
  await expect(operations.install({ command: { name: '../out', text: 'x' } })).rejects.toThrow('needs letters or digits')
  await expect(operations.install({ skill: { name: 'big', text: 'x'.repeat(100_001) } })).rejects.toThrow('100 KB at most')
  expect(fs.readdirSync(home.at('.kbridge')).filter((name) => name.startsWith('.new-'))).toEqual([])
})

it('leaves the files of a failed replacement as they were', async () => {
  await operations.install({ skill: { name: 'tidy', text: 'First' } })
  const rename = fs.promises.rename
  vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
    if (String(to).endsWith('tidy') && !String(from).endsWith('-old')) throw new Error('EBUSY')
    await rename(from, to)
  })
  await expect(operations.install({ skill: { name: 'tidy', text: 'Second' } }, { replace: true })).rejects.toThrow('EBUSY')
  expect(home.text('.kbridge/skills/tidy/SKILL.md')).toContain('First')
})

it('takes what is off out of the upload and the list of a person, and gives it back', async () => {
  home.put('.kbridge/settings.json', { hooks: {} })
  await operations.install({ skill: { name: 'tidy', text: 'Clean' } })
  await operations.install({ agent: { name: 'critic', text: 'Judge' } })
  await operations.install({ command: { name: 'git/undo', text: 'Undo' } })
  const ids = ['skill/tidy', 'agent/critic', 'command/git/undo']
  const all = async () => [await sent('skills'), await sent('agents'), await sent('commands')]
  /** What the page and a chat offer. */
  const callable = async () => [
    ...(await scanSkills(null, { projectClaudeDir: null, userDir: home.at('.kbridge') })), ...(await scanAgents(null, [])),
  ].map(({ name }) => name).sort()
  const before = await all()
  expect(before).toEqual([['tidy/SKILL.md'], ['critic.md'], ['git/undo.md']])
  expect(await callable()).toEqual(['critic', 'git/undo', 'tidy'])

  for (const id of ids) expect((await operations.disable(id)).item).toMatchObject({ id, enabled: false })
  expect(await all()).toEqual([[], [], []])
  expect(await callable()).toEqual([])
  // A new version of one that is off stays off.
  expect((await operations.install({ skill: { name: 'tidy', text: 'Better' } }, { replace: true })).item).toMatchObject({ enabled: false })

  for (const id of ids) expect((await operations.enable(id)).item).toMatchObject({ enabled: true })
  expect(await all()).toEqual(before)
  expect(home.json('.kbridge/settings.json')).toEqual({ hooks: {} })

  await operations.disable('skill/tidy')
  expect((await operations.remove('skill/tidy')).item).toBeNull()
  expect((await operations.install({ skill: { name: 'tidy', text: 'New' } })).item).toMatchObject({ enabled: true })
})

/** What a client sends: these files under a folder of this name. */
async function send(name: string, files: Record<string, string>) {
  const id = await received.request({ op: 'begin', name })
  await received.request({ op: 'write', id, items: Object.entries(files).map(([file, text]) => ({ path: file.split('/'), data: Buffer.from(text).toString('base64') })) })
  return { folder: id }
}
const left = () => fs.readdirSync(home.at('.kbridge/.received'))

it('installs a skill with everything in its folder, named by itself', async () => {
  const files = { 'tidy-main/SKILL.md': '---\nname: Tidy\ndescription: Cleans\n---\n', 'tidy-main/scripts/run.sh': '#!/bin/sh\n', 'tidy-main/notes.md': 'n' }
  const change = await operations.install(await send('tidy-main', files))
  expect(change).toMatchObject({ item: { id: 'skill/tidy', enabled: true, description: 'Cleans' }, server: { state: 'accepted' } })
  expect(fs.readdirSync(home.at('.kbridge/skills/tidy')).sort()).toEqual(['SKILL.md', 'notes.md', 'scripts'])
  if (process.platform !== 'win32') expect(fs.statSync(home.at('.kbridge/skills/tidy/scripts/run.sh')).mode & 0o777).toBe(0o700)

  home.put('.kbridge/skills/tidy/mine.md', 'mine')
  await expect(operations.install(await send('tidy', { 'SKILL.md': 'Other' }))).rejects.toMatchObject({ code: 'EXTENSION_EXISTS' })
  expect(home.text('.kbridge/skills/tidy/mine.md')).toBe('mine')
  await operations.install(await send('tidy', { 'SKILL.md': 'Other' }), { replace: true })
  expect(fs.readdirSync(home.at('.kbridge/skills/tidy'))).toEqual(['SKILL.md'])
  expect(left()).toEqual([])
})

it('installs a plugin of a folder as one of no marketplace, and replaces it with its switch', async () => {
  const plugin = (version: string) => send('lint', { '.claude-plugin/plugin.json': JSON.stringify({ name: 'lint', version }), 'skills/check/SKILL.md': 'Checks' })
  expect((await operations.install(await plugin('1.0.0'))).item).toMatchObject({ id: 'plugin/lint@local', enabled: true, version: '1.0.0', contents: { skills: 1 } })
  await operations.disable('plugin/lint@local')
  await expect(operations.install(await plugin('2.0.0'))).rejects.toMatchObject({ code: 'EXTENSION_EXISTS' })
  expect((await operations.install(await plugin('2.0.0'), { replace: true })).item).toMatchObject({ enabled: false, version: '2.0.0' })
  // One without a manifest is known by its folder.
  expect((await operations.install(await send('helpers', { 'commands/hi.md': 'Hi' }))).item).toMatchObject({ id: 'plugin/helpers@local', contents: { commands: 1 } })
  expect(left()).toEqual([])
})

it('runs a script of a sent plugin with the dependencies that came with it', async () => {
  await operations.install(await send('lint', {
    '.claude-plugin/plugin.json': '{"name":"lint"}', 'hooks/run.js': 'process.stdout.write(require("dep"))', 'node_modules/dep/index.js': 'module.exports = "found"',
  }))
  const { installPath } = home.json('.kbridge/plugins/installed_plugins.json').plugins['lint@local'][0]
  expect(execFileSync(process.execPath, [path.join(installPath, 'hooks/run.js')], { encoding: 'utf8' })).toBe('found')
})

it('refuses a folder that is nothing to install, and keeps none of it', async () => {
  const refused: Array<[Record<string, string>, string]> = [
    [{ 'readme.md': 'x' }, 'no plugin and no SKILL.md'],
    [{ '.claude-plugin/marketplace.json': '{"name":"shop","plugins":[]}' }, 'is a marketplace'],
    [{ 'SKILL.md': 'x'.repeat(100_001) }, '100 KB at most'],
    [{ 'SKILL.md': 'x', ...Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`text${i}.md`, 'x'.repeat(1024 * 1024 - 200_000)])) }, 'MB of text at most'],
    [{ '.claude-plugin/plugin.json': '{' }, ''],
  ]
  for (const [files, why] of refused) {
    const id = await received.request({ op: 'begin', name: 'given' })
    for (const [file, text] of Object.entries(files)) await received.request({ op: 'write', id, items: [{ path: file.split('/'), data: Buffer.from(text).toString('base64') }] })
    await expect(operations.install({ folder: id })).rejects.toThrow(why)
  }
  await expect(send('given', { '../out/SKILL.md': 'x' })).rejects.toThrow('Invalid folder attachment name')
  await expect(operations.install({ folder: 'none' })).rejects.toThrow('expired')
  await expect(received.request({ op: 'finish', id: 'none' })).rejects.toThrow('Install the folder by its id')
  expect(left()).toEqual([])
  expect(fs.existsSync(home.at('.kbridge/skills'))).toBe(false)
  expect((await operations.install({ skill: { name: 'after', text: 'Fine' } })).item).toMatchObject({ enabled: true })
})

it('keeps an upload that waits for a longer change, also for one that fails', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    for (const [name, ends] of [['first', () => ({ ok: true })], ['second', () => { throw new Error('gone') }]] as const) {
      let end = () => {}
      sync.mockImplementationOnce(() => new Promise<void>((resolve) => { end = resolve }).then(ends))
      const longer = operations.install({ command: { name: `slow-${name}`, text: 'Wait' } }).catch((error: Error) => error.message)
      await vi.waitFor(() => expect(sync).toHaveBeenCalled())
      const waiting = operations.install(await send(name, { 'SKILL.md': 'Do' }))
      vi.advanceTimersByTime(600_000)
      await new Promise(setImmediate)
      end()
      expect((await waiting).item).toMatchObject({ id: `skill/${name}`, enabled: true })
      if (name === 'second') expect(await longer).toBe('gone')
      sync.mockClear()
    }
  } finally {
    vi.useRealTimers()
  }
  expect(left()).toEqual([])
})

it('removes what a host that stopped left, once it is a day old', async () => {
  for (const name of ['old', 'new']) home.put(`.kbridge/.received/${name}/SKILL.md`, 'x')
  fs.utimesSync(home.at('.kbridge/.received/old'), 0, 0)
  const id = await received.request({ op: 'begin', name: 'tidy' })
  await received.request({ op: 'abort', id })
  expect(left()).toEqual(['new'])
})

it('answers with why a connector did not start, and replaces it as a whole', async () => {
  const failed = await operations.install({ connector: { name: 'db', type: 'stdio', command: 'missing', env: { KEY: 'k' } } })
  expect(failed).toMatchObject({ item: { state: 'error', problems: [{ code: 'failed', text: 'spawn missing ENOENT' }] }, server: { state: 'not-needed' } })
  await operations.disable('connector/db')
  expect((await operations.install({ connector: { name: 'db', type: 'stdio', command: 'node' } }, { replace: true })).item).toMatchObject({ enabled: false })
  expect(servers).toHaveLength(1)
  expect(servers[0]!.env).toBeUndefined()
  expect((await operations.enable('connector/db')).item).toMatchObject({ enabled: true })
  expect((await operations.remove('connector/db')).item).toBeNull()
  await expect(operations.install({ connector: { name: 'db', type: 'http' } })).rejects.toThrow('a command or an address')
})

it('says whether the server took it', async () => {
  const install = async () => (await operations.install({ skill: { name: 'tidy', text: 'Clean' } }, { replace: true })).server
  sync.mockResolvedValueOnce({ ok: false, error: 'User sync failed: 503' })
  expect(await install()).toEqual({ state: 'failed', reason: 'User sync failed: 503' })
  vi.spyOn(homeSync, 'homeSyncSettings').mockReturnValueOnce({ enabled: true, off: ['skills'], noticeShown: true })
  expect(await install()).toEqual({ state: 'off', reason: 'Synced data leaves out skills.' })
  connected = false
  expect(await install()).toEqual({ state: 'off', reason: 'No Bridge server is set.' })
})

it('refuses what is not the person\'s own or is not there', async () => {
  servers = [{ id: 's', name: 'ours', type: 'stdio', enabled: true, status: 'connected', tools: [], sourceType: 'project', projectRoot: home.at('site') }]
  home.put('secret.md', 'x')
  await expect(operations.remove('plugin/lint@shop/skill/check')).rejects.toThrow('part of a plugin')
  await expect(operations.remove('project/connector/ours')).rejects.toThrow('files of the project')
  for (const id of ['command/../../secret', 'what/ever']) await expect(operations.remove(id)).rejects.toThrow(`There is no extension ${id}.`)
  for (const id of ['skill/none', 'connector/none']) {
    await expect(operations.disable(id)).rejects.toThrow(`There is no extension ${id}.`)
    expect((await operations.remove(id)).item).toBeNull()
  }
  await expect(operations.update('skill/tidy')).rejects.toThrow('Only a plugin')
  expect(fs.existsSync(home.at('secret.md'))).toBe(true)
  // The switch of a connector is Bridge's own, wherever the connector came from.
  expect((await operations.disable('project/connector/ours')).item).toMatchObject({ enabled: false })
})
