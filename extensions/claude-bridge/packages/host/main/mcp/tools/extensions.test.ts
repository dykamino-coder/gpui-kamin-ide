import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ExternalMcpServerInfo } from '@kamin/bridge-contracts/types'
import type { CompatibilityReport } from '@kamin/bridge-contracts/plugin-compatibility'
import { offerExtensions, type HostExtensions } from '../../extensions/host-extensions'
import { Extensions } from '../../extensions/service'
import { testHome } from '../../sources/home.test-support'
import { bridgeExtensions } from './extensions'

vi.mock('@kaminide/host-compat', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

const home = testHome()
const server = (name: string, more: Partial<ExternalMcpServerInfo> = {}): ExternalMcpServerInfo =>
  ({ id: `id-${name}`, name, type: 'stdio', enabled: true, status: 'connected', tools: [], ...more })

let servers: ExternalMcpServerInfo[]
let report: { report: CompatibilityReport | null; error: string | null }
const tested = vi.fn(async (_id: string) => {})
let stop: () => void

beforeEach(() => {
  servers = []
  report = { report: null, error: 'The server is off.' }
  tested.mockClear()
  const extensions = new Extensions({
    folder: () => home.at('site'), announce: () => {}, report: async () => report,
    connectors: { getServers: () => servers, initAll: async () => {}, testServer: tested },
  })
  stop = offerExtensions({ extensions, operations: {} as HostExtensions['operations'], engineOf: (tabId) => tabId === 'tab' ? 'codex' : undefined })
})
afterEach(() => stop())

const ask = async (input: Record<string, unknown>) => {
  const { isError, content } = await bridgeExtensions(input, { tabId: 'tab', cwd: home.at('site') })
  return { isError: isError === true, text: content[0]!.text! }
}
function plugin(name: string, files: Record<string, unknown> = {}) {
  home.put(`copies/${name}/.claude-plugin/plugin.json`, { name, description: `The ${name}` })
  for (const [file, value] of Object.entries(files)) home.put(`copies/${name}/${file}`, value)
  return { [`${name}@shop`]: [{ installPath: home.at(`copies/${name}`), version: '1.2.0' }] }
}
const install = (...plugins: object[]) =>
  home.put('.kbridge/plugins/installed_plugins.json', { version: 2, plugins: Object.assign({}, ...plugins) })

it('lists what is installed, what is broken first, and counts the parts of a plugin', async () => {
  home.put('.kbridge/skills/tidy/SKILL.md', '---\ndescription: Cleans\nversion: 2.0.1\n---\n')
  install(plugin('lint', { 'skills/check/SKILL.md': 'Checks' }))
  servers = [server('files'), server('web', { status: 'error', error: 'spawn web ENOENT' })]
  expect((await ask({ action: 'list' })).text.split('\n')).toEqual([
    '4 found, 1 with a problem.',
    '- connector/web (error)',
    '  Problem: spawn web ENOENT',
    '- plugin/lint@shop 1.2.0 (on): The lint. Holds 1 skill.',
    '- skill/tidy 2.0.1 (on): Cleans.',
    '- connector/files (connected)',
  ])
})

it('shows one kind with the parts of plugins, and one extension with its parts', async () => {
  install(plugin('lint', { 'skills/check/SKILL.md': 'Checks' }))
  servers = [server('files')]
  expect((await ask({ action: 'list', kind: 'skill' })).text).toContain('- plugin/lint@shop/skill/check (on)')
  const one = (await ask({ action: 'list', id: 'plugin/lint@shop' })).text
  expect(one).toContain('- plugin/lint@shop/skill/check (on)')
  expect(one).not.toContain('connector/files')
})

it('checks one: starts its connectors, names their tools and every engine', async () => {
  install(plugin('lint', { 'skills/check/SKILL.md': 'Checks' }))
  servers = [server('lint:db', { pluginName: 'lint', marketplace: 'shop', pluginServerName: 'db', tools: ['query', 'schema'] })]
  report = {
    error: null,
    report: {
      scope: { kind: 'user' }, versions: { server: '1', engines: { claude: {}, codex: {} } as never },
      plugins: [{ id: 'lint@shop', name: 'lint', skills: [], agents: [], hooks: [
        { event: 'Stop', summary: 'echo', engines: { claude: { runs: true }, codex: { runs: false, reason: 'no such event' } } },
      ] }],
    },
  }
  const { text } = await ask({ action: 'check', id: 'plugin/lint@shop' })
  expect(tested).toHaveBeenCalledWith('id-lint:db')
  expect(text).toContain('Tools: query, schema')
  expect(text).toContain('  Claude: runs')
  expect(text).toMatch(/ {2}ChatGPT \(this chat\): runs, .*no such event/)
})

it('finds plugins of the marketplaces by all words, those named so first', async () => {
  expect((await ask({ action: 'search', query: 'lint' })).text).toContain('no marketplaces')
  home.put('market/.claude-plugin/marketplace.json', { name: 'shop', plugins: [
    { name: 'format', source: './a', description: 'Formats and lints code' },
    { name: 'lint', source: './b', version: '1.2.0', keywords: ['code'] },
    { name: 'deploy', source: './c' },
  ] })
  home.put('.kbridge/plugins/known_marketplaces.json', {
    shop: { installLocation: home.at('market'), source: { source: 'directory', path: home.at('market') } },
    gone: { installLocation: home.at('nowhere'), source: { source: 'directory', path: home.at('nowhere') } },
  })
  install(plugin('lint'))
  expect((await ask({ action: 'search', query: 'code LINT' })).text.split('\n')).toEqual([
    '2 found in shop, gone.',
    'The marketplace gone could not be read.',
    '- lint@shop 1.2.0 (installed)',
    '- format@shop: Formats and lints code',
  ])
})

it('refuses what it does not know, with what to give instead', async () => {
  expect(await ask({ action: 'install' })).toEqual({ isError: true, text: 'Error: action must be list, check or search.' })
  expect((await ask({ action: 'list', kind: 'theme' })).text).toContain('plugin, skill, agent, command, connector')
  expect((await ask({ action: 'list', id: 'skill/none' })).text).toContain('There is no extension skill/none. list gives the ids.')
})
