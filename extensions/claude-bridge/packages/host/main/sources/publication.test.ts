import fs from 'node:fs'
import { beforeEach, expect, it, vi } from 'vitest'
import { takeListed, testHome } from './home.test-support'
import { listSource } from './transfer'
import { heldOnce } from '../../held-file.test-support'

const { at, put, text, json } = testHome()
beforeEach(() => { vi.stubEnv('CLAUDE_CONFIG_DIR', '') })

function refuseWrites(reject: (path: string) => boolean) {
  const rename = fs.promises.rename
  return vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
    if (reject(String(to))) throw Object.assign(new Error('no space'), { code: 'ENOSPC', path: to })
    return rename(from, to)
  })
}

const agreements = 'setting/project-connectors'
function permissions() {
  put('.claude/settings.json', { enableAllProjectMcpServers: true })
  put('.claude.json', { projects: { 'C:/work': { enabledMcpjsonServers: ['sample'] } } })
}

it('never publishes a broad permission before the project choices', async () => {
  permissions()
  const writes = refuseWrites(file => file === at('.kbridge/mcp.json'))
  const result = await takeListed('claude', [agreements])
  expect(result.failed).toMatchObject([{ key: agreements, error: 'The disk is full.' }])
  expect(result.failed[0]?.partial).toBeUndefined()
  expect(writes.mock.calls.some(([, file]) => file === at('.kbridge/settings.json'))).toBe(false)
  expect(fs.existsSync(at('.kbridge/mcp.json'))).toBe(false)
})

it.each([false, true])('restores the project file when the global save fails (existing: %s)', async existing => {
  permissions()
  const file = '.kbridge/mcp.json'
  const original = '{ "mcpServers": {} }'
  if (existing) put(file, original)
  refuseWrites(file => file === at('.kbridge/settings.json'))
  const result = await takeListed('claude', [agreements])
  expect(result.failed).toHaveLength(1)
  expect(result.failed[0]?.partial).toBeUndefined()
  expect(fs.existsSync(at('.kbridge/settings.json'))).toBe(false)
  if (existing) expect(text(file)).toBe(original)
  else expect(fs.existsSync(at(file))).toBe(false)
})

it('names the narrower permission and requires a fresh choice if restoration itself fails', async () => {
  permissions()
  put('.kbridge/mcp.json', {})
  let attempts = 0
  const deny = refuseWrites(file => file === at('.kbridge/settings.json') || (file === at('.kbridge/mcp.json') && ++attempts > 1))
  const result = await takeListed('claude', [agreements])
  expect(result.brought).toEqual([])
  expect(result.review).toEqual([agreements])
  expect(result.failed).toMatchObject([{ partial: true, error: expect.stringContaining('Folder permissions were saved') }])
  expect(json('.kbridge/mcp.json').projects['C:/work'].enabledMcpjsonServers).toEqual(['sample'])
  expect(fs.existsSync(at('.kbridge/settings.json'))).toBe(false)
  expect((await listSource('claude')).items[0]).toMatchObject({ partial: true, state: 'both' })
  deny.mockRestore()
  expect((await takeListed('claude', [agreements])).brought).toEqual([agreements])
  expect((await listSource('claude')).items[0]?.partial).toBeUndefined()
})

it('rolls back the connector when its registration cannot be saved', async () => {
  const url = 'https://example.test/mcp'
  put('.claude.json', { mcpServers: { docs: { type: 'http', url } } })
  put('.claude/.credentials.json', { mcpOAuth: { docs: { serverName: 'docs', serverUrl: url, clientId: 'example' } } })
  put('.kbridge/credentials.json', { sourcesSalt: 'fixed' })
  refuseWrites(file => file === at('.kbridge/credentials.json'))
  const result = await takeListed('claude', ['connector/docs'])
  expect(result.failed).toHaveLength(1)
  expect(fs.existsSync(at('.kbridge/mcp.json'))).toBe(false)
})

it.each(['.place', '.replaced', 'both'])('never restores a removed skill after busy cleanup of %s', async blocked => {
  const key = 'skill/a'
  const target = '.kbridge/skills/a/SKILL.md'
  put('.claude/skills/a/SKILL.md', 'alpha')
  put(target, 'previous')
  const rm = fs.promises.rm
  const busy = vi.spyOn(fs.promises, 'rm').mockImplementation(async (file, options) => {
    if ((blocked === 'both' || String(file).endsWith(blocked)) && fs.existsSync(file)) {
      throw Object.assign(new Error('busy'), { code: 'EBUSY' })
    }
    return rm(file, options)
  })
  const result = await takeListed('claude', [key])
  expect(result.brought).toEqual([key])
  expect(result.failed).toEqual([])
  expect(result.warning).toContain('previous copy')
  expect(text(target)).toBe('alpha')
  const next = (await listSource('claude')).items[0]!
  expect(next.state).toBe('same')
  expect(next.error).toBeUndefined()
  busy.mockRestore()
  fs.rmSync(at('.kbridge/skills/a'), { recursive: true })
  put('.claude/skills/b/SKILL.md', 'beta')
  expect((await takeListed('claude', ['skill/b'])).brought).toEqual(['skill/b'])
  expect(fs.existsSync(at(target))).toBe(false)
})

it('keeps an imported disabled plugin off even when the registry cannot be saved', async () => {
  const id = 'a@shop'
  const dir = '.claude/plugins/cache/shop/a/1'
  put(dir + '/.claude-plugin/plugin.json', { name: 'a', version: '1' })
  put('.claude/plugins/installed_plugins.json', { version: 2, plugins: { [id]: [{ installPath: at(dir), version: '1' }] } })
  put('.claude/settings.json', { enabledPlugins: { [id]: false } })
  const installed = '.kbridge/plugins/installed_plugins.json'
  let on: boolean | undefined
  refuseWrites(file => {
    if (file !== at(installed)) return false
    on = json('.kbridge/settings.json').enabledPlugins[id]
    return true
  })
  const result = await takeListed('claude', ['plugin/' + id])
  expect(on).toBe(false)
  expect(fs.existsSync(at(installed))).toBe(false)
  expect(result.failed).toMatchObject([{ partial: true, error: expect.stringContaining('switch was set to off') }])
  expect(result.review).toEqual(['plugin/' + id])
})

it('restores a marketplace directory if the registration fails', async () => {
  const folder = 'plugins/marketplaces/shop'
  const index = folder + '/.claude-plugin/marketplace.json'
  put('.claude/' + index, { plugins: [{ name: 'new' }] })
  put('.kbridge/' + index, { plugins: [{ name: 'old' }] })
  const previous = { shop: {
    source: { source: 'git', url: 'https://example.test/old' },
    installLocation: at('.kbridge/' + folder), catalogOrigin: at('.claude/' + folder),
  } }
  put('.kbridge/plugins/known_marketplaces.json', previous)
  put('.claude/plugins/known_marketplaces.json', {
    shop: { source: { source: 'git', url: 'https://example.test/catalog' }, installLocation: at('.claude/' + folder) },
  })
  refuseWrites(file => file === at('.kbridge/plugins/known_marketplaces.json'))
  const result = await takeListed('claude', ['marketplace/shop'])
  expect(result.failed).toMatchObject([{ error: 'The disk is full.' }])
  expect(result.failed[0]?.partial).toBeUndefined()
  expect(json('.kbridge/' + index)).toEqual({ plugins: [{ name: 'old' }] })
  expect(json('.kbridge/plugins/known_marketplaces.json')).toEqual(previous)
})

it('finishes setup after a failed registry rollback without replacing the registered copy', async () => {
  const id = 'a@shop'
  const key = 'plugin/' + id
  const dir = '.claude/plugins/cache/shop/a/1'
  const installed = '.kbridge/plugins/installed_plugins.json'
  const settings = '.kbridge/settings.json'
  put(dir + '/.claude-plugin/plugin.json', { name: 'a', version: '1' })
  put('.claude/plugins/installed_plugins.json', { version: 2, plugins: { [id]: [{ installPath: at(dir), version: '1' }] } })
  put('.claude/settings.json', { pluginConfigs: { [id]: { choice: 'demo' } } })
  put(installed, { version: 2, plugins: {} })
  let attempts = 0
  const deny = refuseWrites(file => file === at(settings) || (file === at(installed) && ++attempts > 1))
  const result = await takeListed('claude', [key])
  deny.mockRestore()
  expect(result.failed).toMatchObject([{ key, partial: true }])
  expect(result.review).toEqual([key])
  const registry = text(installed)
  expect((await listSource('claude')).items[0]).toMatchObject({ partial: true, state: 'both', settingsOnly: true })
  const again = refuseWrites(file => file === at(settings))
  expect((await takeListed('claude', [key])).failed).toMatchObject([{ key, partial: true }])
  again.mockRestore()
  expect((await takeListed('claude', [key])).brought).toEqual([key])
  expect(json(settings).pluginConfigs[id]).toEqual({ choice: 'demo' })
  expect(text(installed)).toBe(registry)
  expect(fs.readdirSync(at('.kbridge/plugins/cache/shop/a'))).toEqual(['1'])
  const after = (await listSource('claude')).items[0]!
  expect(after.state).toBe('same')
  expect(after.partial).toBeUndefined()
  expect(after.settingsOnly).toBeUndefined()
})

const rule = '---\ntrigger: always_on\n---\nBe kind.\n'

it.each([
  ['a folder', 'claude', 'skill/review', '.claude/skills/review/SKILL.md', '.kbridge/skills/review/SKILL.md'],
  ['a rule', 'antigravity', 'rule/tone.md', '.gemini/config/rules/tone.md', '.kbridge/rules/tone.md'],
] as const)('brings %s that a scanner holds for a moment', async (_, source, key, from, to) => {
  put(from, rule)
  const held = heldOnce('rename', target => target.startsWith(at('.kbridge')))
  expect(await takeListed(source, [key])).toMatchObject({ brought: [key], failed: [] })
  expect(held()).toBeGreaterThan(0)
  expect(text(to)).toContain('Be kind.')
})

it('leaves nothing beside the place of a rule that could not be put there', async () => {
  put('.gemini/config/rules/tone.md', rule)
  refuseWrites(file => file === at('.kbridge/rules/tone.md'))
  expect((await takeListed('antigravity', ['rule/tone.md'])).failed).toMatchObject([{ error: 'The disk is full.' }])
  expect(fs.readdirSync(at('.kbridge/rules'))).toEqual([])
})
