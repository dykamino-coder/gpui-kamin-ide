// An agent changes an extension only after the person was shown what it is, and
// what they were shown is what gets there.
import fs from 'node:fs'
import { beforeEach, expect, it, vi } from 'vitest'
import type { ExtensionReview } from '@kamin/bridge-contracts/extension-review'
import { ReceivedFolders } from '../../extensions/received-folder'
import { ExtensionOperations } from '../../extensions/operations'
import { offerExtensions } from '../../extensions/host-extensions'
import { shownCommand } from '../../extensions/review'
import { Extensions } from '../../extensions/service'
import { runGit } from '../../lib/git-async'
import { testHome } from '../../sources/home.test-support'
import { manageBridgeExtension } from './manage-extension'

vi.mock('@kaminide/host-compat', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../../hooks/emit-bridge-event', () => ({ emitBridgeHookEvent: () => {} }))

const home = testHome()
const shown: ExtensionReview[] = []
/** What the person does with the card. */
let decide: (review: ExtensionReview) => string | undefined | Promise<string | undefined>
let engine: string

beforeEach(() => {
  shown.length = 0
  decide = () => undefined
  engine = 'claude'
  const server = { id: 'one', name: 'wiki', type: 'stdio', enabled: true, status: 'connected', tools: [], sourceType: 'user', command: 'wiki-server', args: ['--token', 'abc123', '--key=zzz', 'https://me:pw@wiki.example/x'] }
  let servers = [server]
  const connectors = {
    getServers: () => servers, initAll: async () => {}, testServer: async () => ({ ok: true, tools: [] }), addServer: vi.fn(), updateServer: vi.fn(),
    removeServer: (id: string) => { servers = servers.filter((one) => one.id !== id) },
    toggleServer: async (id: string, enabled: boolean) => { servers.find((one) => one.id === id)!.enabled = enabled },
  } as any
  const folder = () => home.at('site')
  const extensions = new Extensions({ folder, connectors, report: async () => ({ report: null, error: null }), announce: () => {} })
  const operations = new ExtensionOperations({
    extensions, received: new ReceivedFolders(), folder, connectors, restartPlugins: async () => {}, connected: () => true, sync: async () => ({ ok: true }),
  })
  fs.mkdirSync(home.at('site'), { recursive: true })
  const stop = offerExtensions({ extensions, operations, engineOf: () => engine })
  return () => { stop(); vi.unstubAllEnvs() }
})

async function manage(input: Record<string, unknown>) {
  const { isError, content } = await manageBridgeExtension(input, {
    tabId: 'tab', cwd: home.at('site'),
    askPerson: async (review) => {
      shown.push(review)
      const reason = await decide(review)
      return reason ? { allowed: false, reason } : { allowed: true }
    },
  })
  return { isError: isError === true, text: content[0]!.text! }
}
const rows = (): Record<string, any[]> => fs.existsSync(home.at('.kbridge/plugins/installed_plugins.json')) ? home.json('.kbridge/plugins/installed_plugins.json').plugins : {}
const copies = (id = 'lint') => { try { return fs.readdirSync(home.at(`.kbridge/plugins/cache/shop/${id}`)) } catch { return [] } }
const received = () => { try { return fs.readdirSync(home.at('.kbridge/.received')) } catch { return [] } }

function market(plugins: Record<string, { manifest?: object; files?: Record<string, unknown>; entry?: object }>, at = 'market') {
  for (const [name, { manifest, files }] of Object.entries(plugins)) {
    home.put(`${at}/plugins/${name}/.claude-plugin/plugin.json`, { name, version: '1.0.0', ...manifest })
    for (const [file, value] of Object.entries(files ?? {})) home.put(`${at}/plugins/${name}/${file}`, value)
  }
  home.put(`${at}/.claude-plugin/marketplace.json`, { name: 'shop', plugins: Object.entries(plugins).map(([name, { entry }]) => ({ name, source: `./plugins/${name}`, ...entry })) })
}
const known = (source: object, at = 'market') => home.put('.kbridge/plugins/known_marketplaces.json', { shop: { installLocation: home.at(at), source } })
const directory = () => known({ source: 'directory', path: home.at('market') })
const hooks = (command: string) => ({ hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } })
const LINT = {
  manifest: { description: 'Finds mistakes', version: '1.0.0' },
  files: {
    'skills/check/SKILL.md': '---\ndescription: Checks\n---\n', 'hooks/hooks.json': hooks('node ${CLAUDE_PLUGIN_ROOT}/stop.js'), 'stop.js': 'one',
    '.mcp.json': { mcpServers: { docs: { command: 'npx', args: ['docs', '--api-key', 'k-1'] } } },
    'monitors/monitors.json': [{ name: 'log', command: 'tail -f log' }],
  },
}

it('shows what a plugin of a marketplace is and runs, and installs it once the person allows it', async () => {
  market({ lint: LINT })
  directory()
  decide = () => { expect(rows()).toEqual({}); expect(copies()).toEqual([]); return undefined }
  const { isError, text } = await manage({ action: 'install', source: 'lint@shop' })
  expect(shown).toEqual([{
    action: 'install', kind: 'plugin', id: 'plugin/lint@shop', name: 'lint', description: 'Finds mistakes', version: '1.0.0', source: 'the marketplace shop',
    holds: expect.objectContaining({ skills: 1, hooks: 1, mcpServers: 1 }),
    runs: [
      { kind: 'hook', name: 'Stop', command: 'node ${CLAUDE_PLUGIN_ROOT}/stop.js' },
      { kind: 'connector', name: 'docs', command: 'npx docs --api-key ***' },
      { kind: 'monitor', name: 'log', command: 'tail -f log' },
    ],
    notes: ['Its hooks do not run until you review them, which KBridge asks for next.'],
  }])
  expect(isError).toBe(false)
  expect(text).toContain('Installed plugin/lint@shop.')
  expect(text).toContain('This chat takes the change after the user presses "Reconnect session" in its header; the conversation stays. New chats have it. Its hooks and connectors do not wait for that.')
  expect(rows()['lint@shop']).toHaveLength(1)
})

it('does not send the person to restart a chat for a plugin of hooks alone', async () => {
  market({ stop: { files: { 'hooks/hooks.json': hooks('node stop.js') } } })
  directory()
  const { text } = await manage({ action: 'install', source: 'stop@shop' })
  expect(text).toContain('This chat has the change now.')
  expect(text).not.toContain('Reconnect session')
})

it('changes nothing when the person denies it, and tells the agent why', async () => {
  market({ lint: LINT })
  directory()
  decide = () => 'User denied permission'
  expect(await manage({ action: 'install', source: 'lint@shop' })).toEqual({ isError: true, text: expect.stringContaining('Nothing was changed. User denied permission.') })
  expect([rows(), copies()]).toEqual([{}, []])

  decide = () => undefined
  await manage({ action: 'install', source: 'lint@shop' })
  const before = home.text('.kbridge/plugins/installed_plugins.json')
  decide = () => 'User denied permission'
  home.put('market/plugins/lint/stop.js', 'two')
  for (const action of ['update', 'disable', 'remove']) expect((await manage({ action, id: 'plugin/lint@shop' })).isError).toBe(true)
  for (const action of ['disable', 'remove']) expect((await manage({ action, id: 'connector/wiki' })).isError).toBe(true)
  expect(shown.slice(2).map(({ action, id }) => [action, id])).toEqual([
    ['update', 'plugin/lint@shop'], ['disable', 'plugin/lint@shop'], ['remove', 'plugin/lint@shop'], ['disable', 'connector/wiki'], ['remove', 'connector/wiki'],
  ])
  expect(home.text('.kbridge/plugins/installed_plugins.json')).toBe(before)
  expect(copies()).toHaveLength(1)
})

it('stops when the files are no longer the ones that were shown', async () => {
  market({ lint: LINT })
  directory()
  decide = () => { home.put('market/plugins/lint/stop.js', 'other'); return undefined }
  expect(await manage({ action: 'install', source: 'lint@shop' })).toEqual({ isError: true, text: expect.stringContaining('no longer what the user was shown') })
  expect([rows(), copies()]).toEqual([{}, []])
})

it('names the plugins that come with it and what they run', async () => {
  market({ lint: { manifest: { dependencies: ['base'] } }, base: { files: { 'hooks/hooks.json': hooks('base.sh') } } })
  directory()
  decide = () => 'User denied permission'
  await manage({ action: 'install', source: 'lint@shop' })
  expect(shown[0]).toMatchObject({ runs: [], also: [{ id: 'plugin/base@shop', version: '1.0.0', runs: [{ kind: 'hook', name: 'Stop', command: 'base.sh' }] }] })
  expect([rows(), copies(), copies('base')]).toEqual([{}, [], []])
})

it('turns off, on and removes, without a card when there is nothing to change', async () => {
  market({ lint: LINT })
  directory()
  await manage({ action: 'install', source: 'lint@shop' })
  shown.length = 0
  expect((await manage({ action: 'enable', id: 'plugin/lint@shop' })).text).toContain('is on already')
  expect((await manage({ action: 'update', id: 'plugin/lint@shop' })).text).toContain('is up to date')
  expect((await manage({ action: 'remove', id: 'plugin/none@shop' })).text).toContain('There is no extension')
  expect((await manage({ action: 'disable', id: 'plugin/lint@shop/skill/check' })).isError).toBe(true)
  expect(shown).toEqual([])
  expect((await manage({ action: 'disable', id: 'plugin/lint@shop' })).text).toContain('Turned off plugin/lint@shop.')
  expect((await manage({ action: 'enable', id: 'plugin/lint@shop' })).text).toContain('Turned on plugin/lint@shop.')
  expect(shown[1]).toMatchObject({ action: 'enable', runs: { length: 3 } })
  expect((await manage({ action: 'remove', id: 'plugin/lint@shop' })).text).toContain('Removed plugin/lint@shop.')
  expect([rows(), copies()]).toEqual([{}, []])
})

it('hides the secrets of a connector', async () => {
  expect((await manage({ action: 'disable', id: 'connector/wiki' })).text).toContain('This chat has the change now.')
  expect(shown[0]!.runs[0]!.command).toMatch(/^wiki-server --token \*\*\* --key=\*\*\* https:\/\//)
  expect(JSON.stringify(shown)).not.toMatch(/abc123|zzz|pw@/)
  expect(shownCommand('API_KEY=k1 run --auth-token "a b" --author Ann -H "Authorization: Bearer x.y" --token $TOKEN --key --port 80'))
    .toBe('API_KEY=*** run --auth-token *** --author Ann -H "Authorization: Bearer ***" --token $TOKEN --key --port 80')
  expect(shownCommand('run', ['--secret', 'two words'])).toBe('run --secret ***')
})

it('takes a folder of the working directory as it was shown, and none from outside', async () => {
  home.put('site/tools/tidy/SKILL.md', '---\nname: tidy\ndescription: Cleans\n---\n')
  home.put('site/tools/tidy/run.sh', 'one')
  home.put('site/tools/tidy/.git/config', 'x')
  decide = () => { home.put('site/tools/tidy/run.sh', 'two'); return undefined }
  engine = 'codex'
  const { text } = await manage({ action: 'install', source: './tools/tidy' })
  expect(text).toContain('This chat has the change now.')
  expect(shown[0]).toMatchObject({ kind: 'skill', id: 'skill/tidy', source: 'the folder ./tools/tidy', notes: [expect.stringContaining('2 files')] })
  expect(fs.readdirSync(home.at('.kbridge/skills/tidy')).sort()).toEqual(['SKILL.md', 'run.sh'])
  expect(home.text('.kbridge/skills/tidy/run.sh')).toBe('one')
  expect((await manage({ action: 'install', source: './tools/tidy' })).text).toContain('There is already skill/tidy')
  home.put('outside/SKILL.md', 'x')
  for (const source of ['../outside', home.at('outside'), './none']) expect((await manage({ action: 'install', source })).isError).toBe(true)
  expect(shown).toHaveLength(1)
  expect(received()).toEqual([])
})

it('shows an update of a Git marketplace before anything here is brought to it', async () => {
  const git = (cwd: string, ...args: string[]) => runGit(['-c', 'user.name=F', '-c', 'user.email=f@example.invalid', ...args], { cwd: home.at(cwd), timeoutMs: 30_000 })
  home.put('gitconfig', '[core]\n\tautocrlf = false\n')
  vi.stubEnv('GIT_CONFIG_GLOBAL', home.at('gitconfig'))
  const release = async (version: string) => {
    market({ lint: { ...LINT, manifest: { version } }, other: { manifest: { version } } }, 'remote')
    if (!fs.existsSync(home.at('remote/.git'))) await git('remote', 'init', '--quiet', '--initial-branch=main')
    await git('remote', 'add', '.')
    await git('remote', 'commit', '--quiet', '-m', version)
  }
  await release('1.0.0')
  await runGit(['clone', '--quiet', home.at('remote'), home.at('checkout')], { cwd: home.at('.'), timeoutMs: 30_000 })
  known({ source: 'git', url: home.at('remote') }, 'checkout')
  await manage({ action: 'install', source: 'lint@shop' })
  await manage({ action: 'install', source: 'other@shop' })
  await release('2.0.0')
  const listed = () => home.json('checkout/plugins/lint/.claude-plugin/plugin.json').version
  shown.length = 0
  decide = () => { expect(listed()).toBe('1.0.0'); return 'User denied permission' }
  await manage({ action: 'update', id: 'plugin/lint@shop' })
  expect(shown).toMatchObject([{ action: 'update', before: '1.0.0', version: '2.0.0' }])
  expect([listed(), rows()['lint@shop']![0].version]).toEqual(['1.0.0', '1.0.0'])
  decide = () => undefined
  expect((await manage({ action: 'update', id: 'plugin/lint@shop' })).text).toContain('Updated plugin/lint@shop.')
  expect([rows()['lint@shop']![0].version, rows()['other@shop']![0].version]).toEqual(['2.0.0', '1.0.0'])
  expect(received()).toEqual([])
}, 60_000)

it('needs a card to change anything', async () => {
  market({ lint: LINT })
  directory()
  const { isError, content } = await manageBridgeExtension({ action: 'install', source: 'lint@shop' }, { tabId: 'tab', cwd: home.at('site') })
  expect([isError, content[0]!.text]).toEqual([true, expect.stringContaining('cannot show the user a card')])
  for (const input of [{ action: 'reset' }, { action: 'install' }, { action: 'install', source: 'lint@shop', ref: 'main' }, { action: 'install', source: 'http://example.invalid/x' }, { action: 'remove' }])
    expect((await manage(input)).isError).toBe(true)
  expect([shown, rows()]).toEqual([[], {}])
})
