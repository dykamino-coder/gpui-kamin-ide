import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { listEnabledInstalledPlugins } from '../plugins/enabled'
import { takeListed as takeFromSource, testHome } from './home.test-support'
import { foundSources, listSource } from './transfer'

const { at, put, text, json } = testHome()
const PLUGIN = '.gemini/config/plugins/desk'

beforeEach(() => {
  put('.gemini/oauth_creds.json', { tokens: 'private' })
  put('.gemini/antigravity-cli/antigravity-oauth-token', 'private')
  put('.gemini/antigravity/mcp_oauth_tokens.json', { tokens: 'private' })
  put('.gemini/antigravity-cli/settings.json', { toolPermission: 'strict' })
  put('.gemini/antigravity-cli/mcp_config.json', { mcpServers: { tracker: { command: 'old' }, older: { serverUrl: 'https://older.example.invalid/mcp' } } })
  put('.gemini/config/mcp_config.json', { mcpServers: {
    tracker: { command: 'node', args: ['~/.gemini/config/skills/deploy/server.mjs'], env: { REGION: 'eu' }, cwd: '/work', timeoutSeconds: 20, disabledTools: ['erase'] },
    docs: { url: 'https://docs.example.invalid/mcp', headers: { Authorization: 'Bearer key' }, disabled: true },
    wiki: { url: 'https://wiki.example.invalid/mcp', oauth: { clientId: 'bridge', clientSecret: 'wiki-secret' } },
  } })
  put('.gemini/config/hooks.json', { guard: { PreToolUse: [] } })
  put('.gemini/config/AGENTS.md', 'Answer briefly.')
  put('.gemini/GEMINI.md', 'Answer in Russian.')
  put('.gemini/config/skills/deploy/SKILL.md', '---\nname: deploy\ndescription: Deploys\n---\nDeploy')
  put('.gemini/config/skills/deploy/server.mjs', '')
  put('.gemini/skills/deploy/SKILL.md', 'The older deploy')
  put('.agents/skills/common/SKILL.md', 'For every program')
  put('.gemini/config/global_workflows/release.md', '---\ndescription: Releases\n---\nRelease it')
  put('.gemini/config/agents/reviewer/agent.md', '---\nname: reviewer\ndescription: Reviews\nsubagent: true\ntools: [read_file, run_command, draw]\nmodel: pro\n---\nReview it.\n')
  put('.gemini/config/agents/finder.md', '---\nname: finder\ndescription: "Finds: things"\nmodel: inherit\n---\nFind it.\n')
  put('.gemini/config/rules/style.md', '---\ntrigger: glob\nglobs: "**/*.ts, **/*.tsx"\n---\nNo semicolons.\n')
  put('.gemini/config/rules/tone.md', '---\ntrigger: always_on\n---\nBe kind.\n')
  put('.gemini/config/rules/rare.md', '---\ntrigger: manual\n---\nOnly at times.\n')
  put(`${PLUGIN}/plugin.json`, { name: 'desk', version: '1.2.0', description: 'A desk' })
  put(`${PLUGIN}/mcp_config.json`, { mcpServers: { lamp: { command: 'node', args: ['${PLUGIN_ROOT}/lamp.mjs'] } } })
  put(`${PLUGIN}/skills/sit/SKILL.md`, '---\nname: sit\ndescription: Sits\n---\nSit')
  put(`${PLUGIN}/agents/clerk.md`, '---\nname: clerk\ndescription: Writes\ntools: [write_file]\n---\nWrite.\n')
  put(`${PLUGIN}/hooks.json`, { guard: { PreToolUse: [] } })
  put('.gemini/config/plugins/chair/.antigravity-plugin/plugin.json', { name: 'chair', version: '2.0.0' })
  put('.gemini/config/config.json', { plugins: { chair: { enabled: false } } })
})

const items = async () => new Map((await listSource('antigravity')).items.map((item) => [`${item.kind} ${item.name}`, item]))
const bring = async (...names: string[]) => {
  const all = await items()
  const result = await takeFromSource('antigravity', names.map((name) => all.get(name)!.key))
  expect(result.failed).toEqual([])
}
const snapshot = () => Object.fromEntries(fs.readdirSync(at('.gemini'), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name)).sort().map((file) => [file, fs.readFileSync(file, 'utf8')]))

it('lists what there is, what is off there, and what has no place in Bridge', async () => {
  const { items: all, stays, unreadable } = await listSource('antigravity')
  expect(unreadable).toEqual([])
  expect(Object.fromEntries(all.map(({ kind, name, off }) => [`${kind} ${name}`, off ? 'off' : 'on']))).toEqual({
    'plugin desk': 'on', 'plugin chair': 'off', 'skill deploy': 'on', 'skill common': 'on', 'command release': 'on', 'agent reviewer': 'on', 'agent finder': 'on',
    'rule style': 'on', 'rule tone': 'on', 'rule rare': 'off', 'rule GEMINI': 'on', 'instructions AGENTS.md': 'on',
    'connector tracker': 'on', 'connector docs': 'off', 'connector wiki': 'on', 'connector older': 'on',
  })
  expect(stays).toEqual([
    'the hooks: they are written for the calls of Antigravity, and other engines have none of these',
    'the permissions and the sandbox', 'what the plugins saved for themselves',
    `the skill deploy in ${at('.gemini/skills')}: there is another one with this name`,
  ])
})

it('names a plugin it cannot read once, and lists everything else', async () => {
  put('.gemini/config/plugins/chair/mcp_config.json', '{ "key": "hush" ')
  put('.gemini/config/plugins/table/plugin.json', { name: 'table', version: '1.0.0' })
  put('.gemini/config/plugins/table/mcp_config.json', '{ "key": "hush" ')
  fs.rmSync(at(`${PLUGIN}/agents`), { recursive: true })
  put(`${PLUGIN}/agents`, 'a file where a folder belongs')
  const { items: all, unreadable } = await listSource('antigravity')
  expect(all.filter(({ kind }) => kind === 'plugin')).toEqual([])
  expect(all).toHaveLength(14)
  expect(unreadable.map(({ file }) => path.basename(file)).sort()).toEqual(['chair', 'desk', 'table'])
  expect(unreadable.find(({ file }) => file.endsWith('desk'))!.error).toBe('~/.gemini/config/plugins/desk/agents is a file, a folder is needed.')
  expect(JSON.stringify(unreadable)).not.toContain('hush')
})

it('opens no sign-in, changes nothing there, and has nothing left to bring after all of it came', async () => {
  const before = snapshot()
  const opened: string[] = []
  const reads = [fs.readFileSync, fs.promises.readFile] as const
  vi.spyOn(fs, 'readFileSync').mockImplementation(((file: string, ...rest: []) => { opened.push(String(file)); return reads[0](file, ...rest) }) as never)
  vi.spyOn(fs.promises, 'readFile').mockImplementation(((file: string, ...rest: []) => { opened.push(String(file)); return reads[1](file, ...rest) }) as never)
  await bring(...(await items()).keys())
  expect(opened.some((file) => file.endsWith('mcp_config.json'))).toBe(true)
  expect(opened.filter((file) => /oauth/.test(file))).toEqual([])
  vi.mocked(fs.readFileSync).mockRestore()
  expect(snapshot()).toEqual(before)
  expect(new Set([...(await items()).values()].map(({ state }) => state))).toEqual(new Set(['same']))
})

it('puts connectors into the form of Bridge, and says what they lose', async () => {
  expect((await items()).get('connector tracker')).toMatchObject({
    needs: ['skill/deploy'], notes: ['Comes without timeoutSeconds, disabledTools: KBridge has no such settings'],
  })
  await bring('skill deploy', 'connector tracker', 'connector docs', 'connector wiki', 'connector older')
  const { mcpServers } = json('.kbridge/mcp.json')
  expect(mcpServers.tracker).toMatchObject({ command: 'node', env: { REGION: 'eu' }, workingDirectory: '/work' })
  expect(mcpServers.tracker.args[0].replaceAll('\\', '/')).toMatch(/\.kbridge\/skills\/deploy\/server\.mjs$/)
  expect(mcpServers).toMatchObject({
    docs: { type: 'http', url: 'https://docs.example.invalid/mcp', headers: { Authorization: 'Bearer key' }, disabled: true },
    wiki: { type: 'http', url: 'https://wiki.example.invalid/mcp' },
    older: { type: 'http', url: 'https://older.example.invalid/mcp' },
  })
  expect(Object.values(json('.kbridge/credentials.json').mcpOAuth)).toEqual([
    { serverName: 'wiki', serverUrl: 'https://wiki.example.invalid/mcp', clientId: 'bridge', clientSecret: 'wiki-secret' }])
})

it('writes agents and rules as every engine of Bridge reads them', async () => {
  const all = await items()
  expect(all.get('agent reviewer')!.notes).toEqual([
    'Comes without the tools draw: KBridge has none with such names', 'Comes without model: these are settings of Antigravity'])
  expect(all.get('agent finder')!.notes).toBeUndefined()
  expect(all.get('rule rare')!.notes).toEqual(['Antigravity gave it when you named it, in KBridge every chat gets it'])
  await bring('agent reviewer', 'agent finder', 'rule style', 'rule tone', 'rule GEMINI', 'instructions AGENTS.md', 'command release')
  expect(text('.kbridge/agents/reviewer.md')).toBe('---\nname: reviewer\ndescription: Reviews\ntools: Read, Glob, Grep, Bash\n---\n\nReview it.\n')
  expect(text('.kbridge/agents/finder.md')).toBe('---\nname: finder\ndescription: "Finds: things"\ntools: Read, Glob, Grep\n---\n\nFind it.\n')
  expect(text('.kbridge/rules/style.md')).toBe('---\npaths:\n  - "**/*.ts"\n  - "**/*.tsx"\n---\n\nNo semicolons.\n')
  expect(text('.kbridge/rules/tone.md')).toBe('Be kind.\n')
  expect(text('.kbridge/rules/GEMINI.md')).toBe('Answer in Russian.')
  expect(text('.kbridge/AGENTS.md')).toBe('Answer briefly.')
  expect(text('.kbridge/commands/release.md')).toContain('Release it')
})

it('gives a plugin the form that Bridge runs', async () => {
  expect((await items()).get('plugin desk')).toMatchObject({
    description: 'antigravity · 1.2.0 · A desk', notes: ['Comes without its hooks: they are written for the calls of Antigravity'],
  })
  await bring('plugin desk', 'plugin chair')
  const folder = '.kbridge/plugins/cache/antigravity/desk/desk'
  expect(json(`${folder}/.claude-plugin/plugin.json`)).toEqual({
    name: 'desk', version: '1.2.0', description: 'A desk',
    mcpServers: { lamp: {
      command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/lamp.mjs'], workingDirectory: '${CLAUDE_PLUGIN_ROOT}',
      env: { PLUGIN_ROOT: '${CLAUDE_PLUGIN_ROOT}', PLUGIN_DATA: '${CLAUDE_PLUGIN_DATA}' },
    } },
  })
  expect(text(`${folder}/agents/clerk.md`)).toContain('tools: Write')
  expect((await listEnabledInstalledPlugins({})).map(({ installPath }) => installPath)).toEqual([at(folder)])
})

it('brings one that Antigravity had imported from Claude Code, with the paths and names it left in it', async () => {
  const kit = '.gemini/config/plugins/kit'
  put(`${kit}/plugin.json`, { name: 'kit', version: '3.0.0' })
  put(`${kit}/.claude-plugin/plugin.json`, { name: 'kit', version: '3.0.0', hooks: './hooks/hooks.json' })
  put(`${kit}/hooks.json`, { guard: { PreToolUse: [] } })
  put(`${kit}/server.mjs`, '')
  put(`${kit}/mcp_config.json`, { mcpServers: {
    local: { command: 'node', args: [path.join(at(kit), 'server.mjs')], cwd: at(kit) },
    web: {
      url: 'https://kit.example.invalid/mcp', headers: { Authorization: 'Bearer ${KIT_KEY}' },
      variables: [{ name: 'KIT_KEY', title: 'Key', description: 'The key of the service' }],
    },
  } })
  put(`${kit}/agents/tester.md`, '---\nname: tester\ndescription: Tests\ntools: Read, Bash\nmodel: haiku\n---\nTest.\n')
  expect((await items()).get('plugin kit')).toMatchObject({ off: true, notes: [
    'Comes without its hooks: they are written for the calls of Antigravity', 'Asks for KIT_KEY again: enter them in its settings',
  ] })
  await bring('plugin kit')
  const folder = '.kbridge/plugins/cache/antigravity/kit/kit'
  const manifest = json(`${folder}/.claude-plugin/plugin.json`)
  expect(manifest).not.toHaveProperty('hooks')
  expect(manifest).toMatchObject({
    userConfig: { KIT_KEY: { type: 'string', title: 'Key', description: 'The key of the service', sensitive: true } },
    mcpServers: {
      local: { args: ['${CLAUDE_PLUGIN_ROOT}/server.mjs'], workingDirectory: '${CLAUDE_PLUGIN_ROOT}' },
      web: { headers: { Authorization: 'Bearer ${user_config.KIT_KEY}' } },
    },
  })
  expect(text(`${folder}/agents/tester.md`)).toBe('---\nname: tester\ndescription: Tests\ntools: Read, Bash\nmodel: haiku\n---\n\nTest.\n')
})

it('is found where there is Antigravity, not where Gemini CLI is alone, and not in the image of Bridge', () => {
  expect(foundSources()).toEqual([{ id: 'antigravity', name: 'Antigravity', folder: '~/.gemini' }])
  vi.stubEnv('BRIDGE_CONTAINER', '1')
  expect(foundSources()).toEqual([])
  vi.stubEnv('BRIDGE_CONTAINER', '')
  for (const folder of ['config', 'antigravity-cli']) fs.rmSync(at(`.gemini/${folder}`), { recursive: true })
  expect(foundSources()).toEqual([])
})
