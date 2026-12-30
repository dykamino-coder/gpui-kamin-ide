import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import type { SourceItem } from '@kamin/bridge-contracts/extension-source'
import { userSettingsText } from '../hooks/user-hooks'
import { resetSyncTimers, syncUserData } from '../sync/sync-client'
import { takeListed as takeFromSource, testHome } from './home.test-support'
import { offerFrom } from './offer'
import { foundSources, listSource } from './transfer'

const { at, put, text, json } = testHome()
const windows = process.platform === 'win32'

const CONFIG = () => `
model = "gpt-6"
approval_policy = "on-request"

[mcp_servers.tracker]
command = "node"
args = ["~/.agents/skills/deploy/server.mjs"]
env = { REGION = "eu" }
env_vars = ["TRACKER_KEY", { name = "SHELL_KEY", source = "local" }]
cwd = "/work"
tool_timeout_sec = 20
disabled_tools = ["erase"]

[mcp_servers.docs]
url = "https://docs.example.invalid/mcp"
bearer_token_env_var = "DOCS_TOKEN"
enabled = false

[mcp_servers.wiki]
url = "https://wiki.example.invalid/mcp"
oauth = { client_id = "bridge", client_secret = "wiki-secret" }

[plugins."lint@shop"]
enabled = false

[marketplaces.shop]
source_type = "git"
source = "https://git.example.invalid/shop.git"

[[skills.config]]
name = "old"
enabled = false

[agents]
max_depth = 2

[agents.researcher]
description = "Finds things"
config_file = "roles/researcher.toml"

[[hooks.PreToolUse]]
matcher = "^apply_patch$"
hooks = [{ type = "command", command = "node ~/.codex/skills/guard/check.mjs" }]

[[hooks.Interrupt]]
hooks = [{ type = "command", command = "echo stopped" }]

[hooks.state.'${at('.codex/config.toml')}:pre_tool_use:0:0']
trusted_hash = "sha256:1"
`

beforeEach(() => {
  put('.codex/auth.json', { tokens: 'private' })
  put('.codex/.credentials.json', { tokens: 'private' })
  put('.codex/config.toml', CONFIG())
  put('.codex/hooks.json', { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo done' }] }], PostToolBatch: [] } })
  put('.codex/AGENTS.md', 'Answer briefly.')
  put('.codex/roles/researcher.toml', 'developer_instructions = "Look twice."\nmodel = "gpt-6"\nmodel_reasoning_effort = "high"\n')
  put('.codex/agents/tester.toml', 'name = "tester"\ndescription = "Writes tests"\ndeveloper_instructions = "Test it."\n')
  put('.codex/rules/default.rules', 'prefix_rule(pattern=["ls"])')
  put('.codex/skills/.system/creator/SKILL.md', 'comes with Codex')
  put('.codex/skills/guard/SKILL.md', '---\ndescription: Guards\n---\nGuard')
  put('.codex/skills/guard/check.mjs', '')
  put('.codex/skills/old/SKILL.md', 'Old')
  put('.codex/skills/deploy/SKILL.md', 'The older deploy')
  put('.agents/skills/deploy/SKILL.md', 'Deploy')
  put('.agents/skills/deploy/server.mjs', '')
  for (const version of ['1.9.0', '1.10.0']) put(`.codex/plugins/cache/shop/lint/${version}/.codex-plugin/plugin.json`, { name: 'lint', version, description: 'Lints' })
  put('.codex/plugins/data/lint-shop/kept.txt', 'kept')
  put('.codex/.tmp/marketplaces/shop/.agents/plugins/marketplace.json', { name: 'shop', plugins: [] })
})

const items = async () => new Map((await listSource('codex')).items.map((item) => [`${item.kind} ${item.name}`, item]))
const bring = async (...names: string[]) => {
  const all = await items()
  const result = await takeFromSource('codex', names.map((name) => all.get(name)!.key))
  expect(result.failed).toEqual([])
}

/** Every file below a folder with what is in it. */
const snapshot = (folder: string) => Object.fromEntries(fs.readdirSync(at(folder), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name)).sort().map((file) => [file, fs.readFileSync(file, 'utf8')]))

it('lists what there is, what is off there, and what has no place in Bridge', async () => {
  const { items: all, stays, unreadable } = await listSource('codex')
  expect(unreadable).toEqual([])
  const shown = Object.fromEntries(all.map(({ kind, name, off }: SourceItem) => [`${kind} ${name}`, off ? 'off' : 'on']))
  expect(shown).toEqual({
    'marketplace shop': 'on', 'plugin lint': 'off', 'skill deploy': 'on', 'skill guard': 'on', 'skill old': 'off',
    'agent researcher': 'on', 'agent tester': 'on', 'instructions AGENTS.md': 'on',
    // No one allowed it in Codex, so it does not run there.
    'hook Stop': 'off', 'hook PreToolUse · ^(?:Edit|Write|NotebookEdit)$': 'on',
    'connector tracker': 'on', 'connector docs': 'off', 'connector wiki': 'on',
  })
  expect(stays).toEqual([
    'the rules about commands (rules)', 'the permissions and the sandbox',
    'the hooks for Interrupt: no engine in KBridge has such an event',
    `the skill deploy in ${at('.codex/skills')}: there is another one with this name`,
  ])
})

it('opens no sign-in of Codex and changes nothing in its folders', async () => {
  const before = [snapshot('.codex'), snapshot('.agents')]
  const opened: string[] = []
  const reads = [fs.readFileSync, fs.promises.readFile] as const
  vi.spyOn(fs, 'readFileSync').mockImplementation(((file: string, ...rest: []) => { opened.push(String(file)); return reads[0](file, ...rest) }) as never)
  vi.spyOn(fs.promises, 'readFile').mockImplementation(((file: string, ...rest: []) => { opened.push(String(file)); return reads[1](file, ...rest) }) as never)
  await bring(...(await items()).keys())
  expect(opened.some((file) => file.endsWith('config.toml'))).toBe(true)
  expect(opened.filter((file) => /auth\.json|\.credentials/.test(file))).toEqual([])
  vi.mocked(fs.readFileSync).mockRestore()
  expect([snapshot('.codex'), snapshot('.agents')]).toEqual(before)
  expect(new Set([...(await items()).values()].map(({ state }) => state))).toEqual(new Set(['same']))
})

it('puts connectors into the form of Bridge, and says what they lose', async () => {
  expect((await items()).get('connector tracker')).toMatchObject({
    needs: ['skill/deploy'], notes: ['Comes without tool_timeout_sec, disabled_tools: KBridge has no such settings'],
  })
  expect((await items()).get('connector wiki')!.notes).toEqual(['If it asks for a sign-in, you sign in again'])
  await bring('skill deploy', 'connector tracker', 'connector docs', 'connector wiki')
  expect(json('.kbridge/mcp.json').mcpServers).toEqual({
    tracker: {
      command: 'node', args: ['~/.kbridge/skills/deploy/server.mjs'], workingDirectory: '/work',
      env: { TRACKER_KEY: '${TRACKER_KEY}', SHELL_KEY: '${SHELL_KEY}', REGION: 'eu' },
    },
    docs: { type: 'http', url: 'https://docs.example.invalid/mcp', headers: { Authorization: 'Bearer ${DOCS_TOKEN}' }, disabled: true },
    wiki: { type: 'http', url: 'https://wiki.example.invalid/mcp' },
  })
  expect(Object.values(json('.kbridge/credentials.json').mcpOAuth)).toEqual([
    { serverName: 'wiki', serverUrl: 'https://wiki.example.invalid/mcp', clientId: 'bridge', clientSecret: 'wiki-secret' }])
  expect(text('.kbridge/sources.json') + text('.kbridge/mcp.json')).not.toContain('wiki-secret')
})

it('brings a hook with the tools of Bridge in it, led to the copy of its script', async () => {
  const name = 'hook PreToolUse · ^(?:Edit|Write|NotebookEdit)$'
  expect((await items()).get(name)).toMatchObject({ needs: ['skill/guard'] })
  expect((await items()).get(name)!.notes).toContain('It gets Edit, Write and NotebookEdit calls in place of apply_patch, with the fields of these tools')
  await bring('skill guard', name)
  expect(json('.kbridge/settings.json').hooks.PreToolUse).toEqual([{
    matcher: '^(?:Edit|Write|NotebookEdit)$',
    hooks: [{ type: 'command', command: 'node ~/.kbridge/skills/guard/check.mjs', ...(windows ? { shell: 'powershell' } : {}) }],
  }])
})

it('makes an agent of a role, and brings the newest copy of a plugin with its data', async () => {
  expect((await items()).get('agent researcher')).toMatchObject({ description: 'Finds things', notes: ['Comes without model: these are settings of Codex'] })
  await bring('agent researcher', 'plugin lint', 'marketplace shop')
  expect(text('.kbridge/agents/researcher.md')).toBe('---\nname: researcher\ndescription: Finds things\neffort: high\n---\n\nLook twice.\n')
  expect(json('.kbridge/plugins/installed_plugins.json').plugins['lint@shop']).toEqual([
    { scope: 'user', version: '1.10.0', installPath: at('.kbridge/plugins/cache/shop/lint/1.10.0') }])
  expect(json('.kbridge/settings.json').enabledPlugins).toEqual({ 'lint@shop': false })
  expect(text('.kbridge/plugins/data/lint-shop/kept.txt')).toBe('kept')
  expect(json('.kbridge/plugins/known_marketplaces.json').shop).toMatchObject({
    source: { source: 'git', url: 'https://git.example.invalid/shop.git' }, installLocation: at('.kbridge/plugins/marketplaces/shop') })
})

it('takes the instructions that count in Codex', async () => {
  put('.codex/AGENTS.override.md', 'Answer in verse.')
  await bring('instructions AGENTS.md')
  expect(text('.kbridge/AGENTS.md')).toBe('Answer in verse.')
})

it('names a file that cannot be read without a word of what is in it, and lists the rest', async () => {
  put('.codex/config.toml', 'model = "gpt-6"\nkey = "secret-value\n')
  const { items: all, unreadable } = await listSource('codex')
  expect(unreadable).toEqual([{ file: at('.codex/config.toml'), error: 'Line 2 is not valid TOML.' }])
  expect(all.map(({ name }) => name)).toEqual(expect.arrayContaining(['guard', 'tester', 'AGENTS.md']))
})

it('goes to the server in the one upload that all three engines get', async () => {
  const bodies: string[] = []
  vi.stubGlobal('fetch', async (_url: string, { body }: { body: string }) => { bodies.push(body); return new Response('{}') })
  await bring('skill guard', 'agent tester', 'instructions AGENTS.md', 'hook Stop')
  await syncUserData('ws://test', 'token')
  vi.unstubAllGlobals()
  resetSyncTimers()
  const sent = JSON.parse(bodies.at(-1)!)
  expect(sent).toMatchObject({ claudeMd: 'Answer briefly.', skills: { 'guard/SKILL.md': expect.stringContaining('Guard') }, agents: { 'tester.md': expect.stringContaining('Test it.') } })
  expect(JSON.parse(sent.settings).hooks.Stop[0].hooks[0].command).toBe('echo done')
})

it('is found where there is Codex, but not in the image of Bridge, where that folder belongs to the server', () => {
  expect(foundSources().map(({ id }) => id)).toEqual(['codex'])
  vi.stubEnv('BRIDGE_CONTAINER', '1')
  expect(foundSources()).toEqual([])
})

it('is offered as something Bridge never worked with, also after an update', async () => {
  expect(await offerFrom('codex', false)).toMatchObject({ fresh: true, list: { source: 'codex' } })
})

it('stops the tools when a chosen hook of Codex did not come', () => {
  put('.kbridge/sources.json', { codex: { taken: {}, failed: { 'hook/1': { name: 'PreToolUse', error: 'The disk is full.' } } } })
  expect(userSettingsText()).toContain('The hook PreToolUse you chose is not in KBridge: The disk is full.')
})
