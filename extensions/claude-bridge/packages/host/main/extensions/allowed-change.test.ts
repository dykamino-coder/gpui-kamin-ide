// Between the answer of the person and the change something else can take the
// place of what they were shown. Then nothing is changed.
import fs from 'node:fs'
import { beforeEach, expect, it, vi } from 'vitest'
import type { ExtensionReview } from '@kamin/bridge-contracts/extension-review'
import { switchedOff } from '../components/switched-off'
import { testHome } from '../sources/home.test-support'
import { ExtensionOperations } from './operations'
import { ReceivedFolders } from './received-folder'
import { Extensions } from './service'

vi.mock('@kaminide/host-compat', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../hooks/emit-bridge-event', () => ({ emitBridgeHookEvent: () => {} }))

const home = testHome()
const CHANGED = /no longer what the user was shown/
let servers: any[]
let operations: ExtensionOperations
let shown: ExtensionReview[]
/** What happens while the card is open. */
let meanwhile: () => void
const approve = async (review: ExtensionReview) => { shown.push(review); meanwhile() }
const wiki = (id: string, command = 'wiki') => ({ id, name: 'wiki', type: 'stdio', command, args: [], enabled: true, status: 'connected', tools: [], sourceType: 'user' })

beforeEach(() => {
  servers = [wiki('one')]
  shown = []
  meanwhile = () => {}
  const connectors = {
    getServers: () => servers, initAll: async () => {}, testServer: async () => ({ ok: true, tools: [] }), addServer: vi.fn(), updateServer: vi.fn(),
    removeServer: (id: string) => { servers = servers.filter((one) => one.id !== id) },
    toggleServer: async (id: string, enabled: boolean) => { servers.find((one) => one.id === id).enabled = enabled },
  } as any
  const folder = () => home.at('site')
  operations = new ExtensionOperations({
    extensions: new Extensions({ folder, connectors, report: async () => ({ report: null, error: null }), announce: () => {} }),
    received: new ReceivedFolders(), folder, connectors, restartPlugins: async () => {}, connected: () => false, sync: async () => ({ ok: true }),
  })
})

const SKILL = '---\nname: tidy\ndescription: Cleans\n---\n'
const tidy = (script: string, at = '.kbridge/skills/tidy') => { home.put(`${at}/SKILL.md`, SKILL); home.put(`${at}/run.sh`, script) }

it('refuses a change of a plugin that was not there when it was looked at', async () => {
  home.put('market/plugins/lint/.claude-plugin/plugin.json', { name: 'lint', version: '1.0.0' })
  home.put('market/.claude-plugin/marketplace.json', { name: 'shop', plugins: [{ name: 'lint', source: './plugins/lint' }] })
  home.put('.kbridge/plugins/known_marketplaces.json', { shop: { installLocation: home.at('market'), source: { source: 'directory', path: home.at('market') } } })
  // The look finds nothing to remove. The person installs it before the second pass.
  const removal = operations.remove('plugin/lint@shop', approve)
  const installed = operations.install({ marketplace: 'shop', name: 'lint' })
  await expect(removal).rejects.toThrow(CHANGED)
  await installed
  expect(shown).toEqual([])
  expect(Object.keys(home.json('.kbridge/plugins/installed_plugins.json').plugins)).toEqual(['lint@shop'])
})

it.each(['disable', 'remove'] as const)('%s leaves another connector under the same name alone', async (action) => {
  // Added again under its name, or given another command or key.
  for (const other of [wiki('two'), wiki('one', 'other'), { ...wiki('one'), env: { KEY: 'other' } }]) {
    servers = [wiki('one')]
    meanwhile = () => { servers = [other] }
    await expect(operations[action]('connector/wiki', approve)).rejects.toThrow(CHANGED)
    expect(servers).toEqual([other])
    expect(other.enabled).toBe(true)
  }
  // How it runs is not what the person was asked about.
  servers = [wiki('one')]
  meanwhile = () => { servers = [{ ...wiki('one'), status: 'error', tools: ['a'] }] }
  await operations[action]('connector/wiki', approve)
  expect(servers.filter((one) => one.enabled)).toEqual([])
})

it.each(['disable', 'remove'] as const)('%s leaves another skill or agent under the same name alone', async (action) => {
  tidy('one')
  home.put('.kbridge/agents/ann.md', '---\ndescription: A\n---\none')
  meanwhile = () => tidy('two')
  await expect(operations[action]('skill/tidy', approve)).rejects.toThrow(CHANGED)
  meanwhile = () => home.put('.kbridge/agents/ann.md', '---\ndescription: A\n---\ntwo')
  await expect(operations[action]('agent/ann', approve)).rejects.toThrow(CHANGED)
  expect(home.text('.kbridge/skills/tidy/run.sh')).toBe('two')
  expect(home.text('.kbridge/agents/ann.md')).toContain('two')
  expect(switchedOff()).toEqual(new Set())
  meanwhile = () => {}
  await operations[action]('skill/tidy', approve)
  expect(action === 'remove' ? fs.existsSync(home.at('.kbridge/skills/tidy')) : switchedOff().has('skill/tidy')).toBe(action !== 'remove')
})

it('does not put a skill in place of one that the person was not told of', async () => {
  tidy('new', 'site/tidy')
  const install = () => operations.installFromWorkspace('tidy', home.at('site'), true, approve)
  meanwhile = () => tidy('mine')
  await expect(install()).rejects.toThrow(CHANGED)
  meanwhile = () => tidy('mine, longer')
  await expect(install()).rejects.toThrow(CHANGED)
  expect(home.text('.kbridge/skills/tidy/run.sh')).toBe('mine, longer')
  meanwhile = () => {}
  await install()
  expect(home.text('.kbridge/skills/tidy/run.sh')).toBe('new')
  expect(shown.map(({ notes }) => notes!.length)).toEqual([1, 2, 2])
})
