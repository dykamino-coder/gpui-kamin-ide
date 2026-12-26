import fs from 'node:fs'
import { beforeEach, expect, it, vi } from 'vitest'
import type { ExtensionItem } from '@kamin/bridge-contracts/extension-item'
import type { ExternalMcpServerInfo } from '@kamin/bridge-contracts/types'
import type { CompatibilityReport } from '@kamin/bridge-contracts/plugin-compatibility'
import { testHome } from '../sources/home.test-support'
import { Extensions } from './service'

vi.mock('@kaminide/host-compat', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

const home = testHome()
const server = (name: string, more: Partial<ExternalMcpServerInfo> = {}): ExternalMcpServerInfo =>
  ({ id: `id-${name}`, name, type: 'stdio', enabled: true, status: 'connected', tools: [], ...more })
const NO_REPORT = { report: null, error: 'The server is off.' }

let servers: ExternalMcpServerInfo[]
let report: { report: CompatibilityReport | null; error: string | null }
const announce = vi.fn()
const tested = vi.fn(async (_id: string) => {})
const initAll = vi.fn(async () => {})
const asked = vi.fn()
let extensions: Extensions

beforeEach(() => {
  servers = []
  report = NO_REPORT
  for (const mock of [announce, tested, initAll, asked]) mock.mockClear()
  extensions = new Extensions({
    folder: () => home.at('site'), announce,
    connectors: { getServers: () => servers, initAll, testServer: tested },
    report: async ({ read }) => { asked(read); return report },
  })
})

/** An installed plugin with these files. */
function plugin(name: string, manifest: object, files: Record<string, unknown> = {}) {
  home.put(`copies/${name}/.claude-plugin/plugin.json`, { name, ...manifest })
  for (const [file, value] of Object.entries(files)) home.put(`copies/${name}/${file}`, value)
  return { [`${name}@shop`]: [{ installPath: home.at(`copies/${name}`), version: '1.2.0' }] }
}
const install = (...plugins: object[]) =>
  home.put('.kbridge/plugins/installed_plugins.json', { version: 2, plugins: Object.assign({}, ...plugins) })
const items = async () => (await extensions.list()).items
const item = async (id: string): Promise<ExtensionItem | undefined> => (await items()).find((one) => one.id === id)
const codes = (one?: ExtensionItem) => one?.problems.map(({ code }) => code)

it('names every kind by where it lies, with those only the agent calls', async () => {
  home.put('.kbridge/skills/tidy/SKILL.md', '---\nname: Tidy up\ndescription: Cleans\nversion: 2.0.1\n---\n')
  home.put('.kbridge/skills/quiet/SKILL.md', '---\nuser-invocable: false\n---\nFor the agent')
  home.put('.kbridge/commands/git/undo.md', 'Undo')
  home.put('.kbridge/agents/critic.md', '---\nname: The Critic\n---\n')
  home.put('site/.claude/skills/tidy/SKILL.md', 'The project has its own')
  install(plugin('lint', {}, { 'skills/check/SKILL.md': 'Checks', 'agents/judge.md': 'Judges' }))
  servers = [
    server('files'),
    server('lint:db', { pluginName: 'lint', marketplace: 'shop', pluginServerName: 'db' }),
    server('ours', { projectRoot: home.at('site'), sourceType: 'project' }),
    server('elsewhere', { projectRoot: home.at('other'), sourceType: 'project' }),
  ]
  const list = await items()
  expect(list.map(({ id, from }) => [id, from])).toEqual([
    ['plugin/lint@shop', 'user'],
    ['project/skill/tidy', 'project'],
    ['skill/quiet', 'user'],
    ['skill/tidy', 'user'],
    ['command/git/undo', 'user'],
    ['plugin/lint@shop/skill/check', 'plugin:lint@shop'],
    ['agent/critic', 'user'],
    ['plugin/lint@shop/agent/judge', 'plugin:lint@shop'],
    ['project/connector/ours', 'project'],
    ['connector/files', 'user'],
    ['plugin/lint@shop/connector/db', 'plugin:lint@shop'],
  ])
  expect(list.find(({ id }) => id === 'skill/tidy')).toEqual({
    id: 'skill/tidy', kind: 'skill', name: 'Tidy up', from: 'user', description: 'Cleans', version: '2.0.1', enabled: true,
    engines: {}, unchecked: 'The server does not report on this kind of extension yet.', problems: [],
  })
})

it('says what a plugin lacks and what to do about it', async () => {
  install(plugin('lint', { dependencies: ['base'], userConfig: { key: { type: 'string', required: true, title: 'API key' }, level: { required: true, default: 'low' } } }, {
    'hooks/hooks.json': { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo done' }] }] } },
  }))
  servers = [server('lint:db', { pluginName: 'lint', marketplace: 'shop', pluginServerName: 'db', status: 'error', error: 'spawn db ENOENT' })]
  const lint = await item('plugin/lint@shop')
  expect(codes(lint)).toEqual(['hooks-wait', 'option-missing', 'dependency', 'failed'])
  expect(lint!.problems[1]!.text).toBe('Its option "API key" has no value.')
  expect(lint!.problems[3]!.text).toBe('Connector db: spawn db ENOENT')
  expect(lint).toMatchObject({ enabled: true, version: '1.2.0', contents: { hooks: 1 }, unchecked: 'The server is off.' })

  home.put('.kbridge/settings.json', { enabledPlugins: { 'lint@shop': false }, pluginConfigs: { 'lint@shop': { options: { key: 'k' } } } })
  expect(await item('plugin/lint@shop')).toMatchObject({ enabled: false, unchecked: 'It is off.', problems: [] })
})

it('says why an installed plugin does not run', async () => {
  const gone = { 'gone@shop': [{ installPath: home.at('nowhere') }] }
  const twin = { 'lint@other': [{ installPath: home.at('copies/lint') }] }
  install(plugin('lint', {}), twin, gone)
  expect(codes(await item('plugin/gone@shop'))).toEqual(['files-missing'])
  const [on, off] = [await item('plugin/lint@other'), await item('plugin/lint@shop')]
  expect([on!.enabled, off!.enabled]).toEqual([true, false])
  expect(off!.problems).toEqual([{ code: 'same-name', text: 'It does not run: lint@other has the same name.', fix: 'Turn one of them off.' }])
})

it('takes from the report where a plugin and its agents run', async () => {
  install(plugin('lint', {}, { 'agents/judge.md': 'Judges' }), plugin('late', {}))
  const runs = { runs: true }, refused = { runs: false, reason: 'no such event' }
  report = {
    error: null,
    report: {
      scope: { kind: 'user' }, versions: { server: '1', engines: { claude: {}, codex: {}, antigravity: {} } as never },
      plugins: [{
        id: 'lint@shop', name: 'lint', skills: [], notCarried: ['themes: no place for them'],
        hooks: [{ event: 'Stop', summary: 'echo', engines: { claude: runs, codex: refused, antigravity: refused } }],
        agents: [{ name: 'lint:judge', engines: {
          claude: { runs: true, notCarried: ['hooks'] }, codex: { runs: true, notCarried: [] }, antigravity: { ...refused, notCarried: [] },
        } }],
      }],
    },
  }
  expect(await item('plugin/lint@shop')).toMatchObject({
    engines: {
      claude: { runs: true },
      codex: { runs: true, reason: 'Stop hook: no such event' },
      antigravity: { runs: false, reason: 'Stop hook: no such event; agent lint:judge: no such event' },
    },
    problems: [{ code: 'not-carried' }],
  })
  expect((await item('plugin/lint@shop/agent/judge'))!.engines).toEqual({
    claude: { runs: true, reason: 'Without hooks' }, codex: { runs: true }, antigravity: refused,
  })
  expect(await item('plugin/late@shop')).toMatchObject({ engines: {}, unchecked: 'The server does not have this plugin yet.' })
})

it('names what could not be read and keeps the rest', async () => {
  home.put('.kbridge/plugins/installed_plugins.json', '{"version": 2,')
  home.put('.kbridge/skills/tidy/SKILL.md', 'Cleans')
  const { items: rest, unreadable } = await extensions.list()
  expect(rest.map(({ id }) => id)).toEqual(['skill/tidy'])
  expect(unreadable.map(({ kinds }) => kinds)).toEqual([['agent'], ['plugin']])
  expect(unreadable[0]!.error).toMatch(/^installed_plugins\.json could not be read/)
})

it('waits for the agreement to a project connector and does not try one that is off', async () => {
  servers = [server('ours', { projectRoot: home.at('site'), enabled: false, consent: { key: 'k', given: false } })]
  const { items: [ours] } = await extensions.check({ id: 'project/connector/ours' })
  expect(codes(ours)).toEqual(['consent'])
  expect(tested).not.toHaveBeenCalled()
})

it('checks by reading anew and trying the connectors of what was asked about', async () => {
  servers = [server('files'), server('lint:db', { pluginName: 'lint', marketplace: 'shop' })]
  await extensions.check({ id: 'connector/files' })
  expect([initAll.mock.calls.length, tested.mock.calls, asked.mock.calls]).toEqual([1, [['id-files']], [['again']]])
  await expect(extensions.check({ id: 'skill/none' })).rejects.toThrow('There is no extension skill/none.')
})

it('does not read the files again when only a connector changed', async () => {
  home.put('.kbridge/skills/tidy/SKILL.md', 'Clean')
  servers = [server('files', { status: 'connecting' })]
  await extensions.list()
  const read = vi.spyOn(fs.promises, 'readFile')
  servers = [server('files')]
  extensions.connectorsChanged()
  await vi.waitFor(() => expect(announce).toHaveBeenCalledTimes(1))
  expect(read).not.toHaveBeenCalled()

  home.put('.kbridge/skills/tidy/SKILL.md', 'Clean up')
  extensions.changed()
  await vi.waitFor(() => expect(announce).toHaveBeenCalledTimes(2))
  expect(read).toHaveBeenCalled()
  // What a program asks for is always read.
  home.put('.kbridge/skills/tidy/SKILL.md', 'Clean it all')
  expect(await item('skill/tidy')).toMatchObject({ description: 'Clean it all' })
})

it('tells of a change once, with the version of the new list, and only after the first list', async () => {
  extensions.changed()
  expect(asked).not.toHaveBeenCalled()
  const first = await extensions.list()
  extensions.changed()
  await vi.waitFor(() => expect(asked).toHaveBeenCalledWith('settled'))
  expect(announce).not.toHaveBeenCalled()

  home.put('.kbridge/skills/tidy/SKILL.md', 'Cleans')
  extensions.changed()
  extensions.changed()
  await vi.waitFor(() => expect(announce).toHaveBeenCalled())
  const { version } = await extensions.list()
  expect(version).not.toBe(first.version)
  expect(announce.mock.calls).toEqual([[version]])
  await extensions.list({ cwd: home.at('other') })
  expect(announce).toHaveBeenCalledTimes(1)
})
