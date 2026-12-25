// Everything Bridge can bring from Codex. Its folder is only read; its
// sign-ins (auth.json, .credentials.json) are not even opened.
import fs from 'node:fs'
import path from 'node:path'
import type { SourceList } from '@kamin/bridge-contracts/extension-source'
import { bridgeHome, codexHome } from '../bridge-home'
import { readJsonObject } from '../json-settings'
import { pluginManifestObjectAsync } from '../plugins/manifest-file'
import { agentOf, connectorOf, hooksOf, readToml, roleFiles, type CodexAgent } from './codex-form'
import { findConnectors } from './connectors'
import { entries, findFiles, instructionsAt, type Place } from './files'
import { field, isObject, objectOf, put, type Context, type Found, type Json } from './found'
import type { SourceFolder } from './moved-paths'
import { findPlugins } from './plugins'
import { findHooks } from './settings'

type Failed = (file: string, error: unknown) => void

export const codexFolders = (): SourceFolder[] => {
  const { root, skills } = codexHome()
  return [{ root, kinds: { skills: 'skill', plugins: 'plugin' } }, { root: path.dirname(skills[0]!), kinds: { skills: 'skill' } }]
}

const isFolder = (at: string): boolean => fs.statSync(at, { throwIfNoEntry: false })?.isDirectory() === true
const foldersIn = async (folder: string): Promise<string[]> =>
  (await fs.promises.readdir(folder).catch(() => [])).filter((name) => isFolder(path.join(folder, name)))

async function skills(config: Json, stays: string[]): Promise<Place[]> {
  const choices = objectOf(config.skills).config
  const off = (Array.isArray(choices) ? choices : []).filter((choice) => isObject(choice) && choice.enabled === false)
  const all = new Map<string, Place>()
  for (const folder of codexHome().skills) {
    for (const place of await entries('skill', folder, bridgeHome().skills)) {
      // `.system` has the skills that come with Codex itself.
      if (place.id.startsWith('.') || !isFolder(place.from)) continue
      if (all.has(place.id)) stays.push(`the skill ${place.id} in ${folder}: there is another one with this name`)
      else all.set(place.id, { ...place, off: off.some((one) => one.name === place.id || (typeof one.path === 'string' && !path.relative(place.from, path.dirname(one.path)))) })
    }
  }
  return [...all.values()]
}

function instructions(): Place[] {
  for (const name of ['AGENTS.override.md', 'AGENTS.md']) {
    const file = path.join(codexHome().root, name)
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8').trim()) return [instructionsAt(file, 'AGENTS.md')]
  }
  return []
}

async function agents(config: Json, failed: Failed): Promise<CodexAgent[]> {
  const home = codexHome()
  const all = new Map<string, CodexAgent>()
  const declared = new Set<string>()
  const add = (name: string, file: string | undefined, role: Json) => {
    try {
      const whole = { ...role, ...(file ? readToml(file) : {}) }
      const agent = agentOf(typeof whole.name === 'string' && whole.name.trim() ? whole.name.trim() : name, whole)
      if (!all.has(agent.name)) all.set(agent.name, agent)
    } catch (error) { failed(file ?? home.config, error) }
  }
  for (const [name, role] of Object.entries(objectOf(config.agents))) {
    if (!isObject(role)) continue // a setting of all agents
    const file = typeof role.config_file === 'string' ? path.resolve(home.root, role.config_file) : undefined
    if (file) declared.add(file)
    add(name, file, role)
  }
  for (const file of await roleFiles(home.agents)) if (!declared.has(file)) add(path.basename(file, '.toml'), file, {})
  return [...all.values()]
}

function findAgents({ mark }: Context, all: CodexAgent[]): Found[] {
  return all.map(({ name, description, text, notes }) => {
    const to = path.join(bridgeHome().agents, `${name.replace(/[^\p{L}\p{N}._-]+/gu, '-')}.md`)
    return {
      kind: 'agent', id: name, name, description, notes, theirs: mark(text),
      ours: fs.existsSync(to) ? mark(isFolder(to) ? '' : fs.readFileSync(to, 'utf8')) : undefined,
      async take() {
        await fs.promises.mkdir(path.dirname(to), { recursive: true })
        await fs.promises.writeFile(`${to}.part`, text)
        await fs.promises.rename(`${to}.part`, to)
        return mark(text)
      },
    }
  })
}

const byVersion = new Intl.Collator('en', { numeric: true })

/** The plugins and marketplaces of Codex as Claude Code would list its own. */
async function pluginLists(config: Json): Promise<{ marketplaces: Json; installed: Json; enabledPlugins: Json }> {
  const home = codexHome()
  const marketplaces: Json = {}
  for (const [name, entry] of Object.entries(objectOf(config.marketplaces))) {
    if (!isObject(entry) || typeof entry.source !== 'string') continue
    const local = entry.source_type === 'local'
    put(marketplaces, name, {
      source: local ? { source: 'directory', path: entry.source } : { source: 'git', url: entry.source, ...(entry.ref ? { ref: entry.ref } : {}) },
      installLocation: local ? entry.source : path.join(home.marketplaces, name),
      lastUpdated: entry.last_updated ?? '',
    })
  }
  const plugins: Json = {}
  const enabledPlugins: Json = {}
  const { _default: usual, ...choices } = objectOf(config.plugins)
  for (const marketplace of await foldersIn(home.pluginCache)) {
    for (const name of await foldersIn(path.join(home.pluginCache, marketplace))) {
      const folder = path.join(home.pluginCache, marketplace, name)
      const versions = await foldersIn(folder)
      const version = versions.includes('local') ? 'local' : versions.sort(byVersion.compare).at(-1)
      if (!version) continue
      const installPath = path.join(folder, version)
      const manifest = objectOf(await pluginManifestObjectAsync(installPath).catch(() => null))
      const id = `${name}@${marketplace}`
      put(plugins, id, [{ scope: 'user', installPath, version: version === 'local' ? manifest.version ?? version : version }])
      const on = objectOf(field(choices, id)).enabled ?? objectOf(usual).enabled
      if (typeof on === 'boolean') put(enabledPlugins, id, on)
    }
  }
  return { marketplaces, installed: { version: 2, plugins }, enabledPlugins }
}

function whatStays(config: Json): string[] {
  const has = (...names: string[]) => names.some((name) => config[name] !== undefined)
  const { root } = codexHome()
  return [
    ...(isFolder(path.join(root, 'rules')) ? ['the rules about commands (rules)'] : []),
    ...(isFolder(path.join(root, 'prompts')) ? ['the old prompts (prompts)'] : []),
    ...(has('approval_policy', 'sandbox_mode', 'permissions', 'default_permissions') ? ['the permissions and the sandbox'] : []),
    ...(has('developer_instructions', 'model_instructions_file') ? ['the instructions in config.toml'] : []),
    ...(has('notify') ? ['the notify command'] : []),
  ]
}

export async function findInCodex(context: Context): Promise<{ found: Found[]; unreadable: SourceList['unreadable']; stays: string[] }> {
  const home = codexHome()
  const unreadable: SourceList['unreadable'] = []
  const failed: Failed = (file, error) => { unreadable.push({ file, error: error instanceof Error ? error.message : String(error) }) }
  const read = (file: string, how: (file: string) => Json): Json => {
    try { return how(file) } catch (error) { failed(file, error); return {} }
  }
  const config = read(home.config, readToml)
  const stays = whatStays(config)

  const { state, ...inConfig } = objectOf(config.hooks)
  const { hooks, about, unknown } = hooksOf(
    [{ file: home.hooks, hooks: objectOf(read(home.hooks, readJsonObject).hooks) }, { file: home.config, hooks: inConfig }], objectOf(state))
  stays.push(...unknown.map((event) => `the hooks for ${event}: no engine in Bridge has such an event`))
  const features = objectOf(config.features)
  const disableAllHooks = (features.hooks ?? features.codex_hooks) === false

  const mcpServers: Json = {}
  const mcpOAuth: Json = {}
  const notes = new Map<string, string[]>()
  for (const [name, server] of Object.entries(objectOf(config.mcp_servers))) {
    if (!isObject(server)) continue
    const connector = connectorOf(name, server)
    put(mcpServers, name, connector.entry)
    if (connector.registration) put(mcpOAuth, name, connector.registration)
    notes.set(name, connector.notes)
  }

  const { marketplaces, installed, enabledPlugins } = await pluginLists(config)
  return {
    found: [
      ...await findPlugins(context, { root: home.root, data: home.pluginData, settings: { enabledPlugins }, credentials: {}, marketplaces, installed }),
      ...await findFiles(context, [...await skills(config, stays), ...instructions()], failed),
      ...findAgents(context, await agents(config, failed)),
      ...findHooks(context, { hooks, disableAllHooks }, about),
      ...findConnectors(context, { settings: {}, connectors: { mcpServers }, credentials: { mcpOAuth }, notes }),
    ],
    unreadable, stays,
  }
}
