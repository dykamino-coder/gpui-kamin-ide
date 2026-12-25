// Everything Bridge can bring from Antigravity. Its folder is only read; its
// sign-ins (antigravity-oauth-token, mcp_oauth_tokens.json) are not even opened.
import fs from 'node:fs'
import path from 'node:path'
import type { SourceList } from '@kamin/bridge-contracts/extension-source'
import { antigravityHome, bridgeHome } from '../bridge-home'
import { readJsonObject } from '../json-settings'
import { agentFrom, agentName, asksForSettings, connectorFrom, intoClaudeForm, pluginManifest, pluginNotes, ruleFrom } from './antigravity-form'
import { findConnectors } from './connectors'
import { entries, findFiles, instructionsAt, pages, written, type Place } from './files'
import { field, isObject, objectOf, put, type Context, type Found, type Json } from './found'
import type { SourceFolder } from './moved-paths'
import { findPlugins } from './plugins'

type Failed = (file: string, error: unknown) => void

export const antigravityFolders = (): SourceFolder[] => {
  const { config, app, shared } = antigravityHome()
  return [config, app, shared].map((root) => ({ root, kinds: { skills: 'skill' } }))
}

/** It shares its folder with Gemini CLI, which may be there alone. */
export const hasAntigravity = (): boolean => {
  const { config, app } = antigravityHome()
  return fs.existsSync(config) || fs.existsSync(app)
}

/** Of two with one name the first is the one Antigravity uses. */
async function fromFolders(folders: string[], placesIn: (folder: string) => Promise<Place[]>, stays: string[]): Promise<Place[]> {
  const all = new Map<string, Place>()
  for (const folder of folders) {
    for (const place of await placesIn(folder)) {
      if (all.has(place.id)) stays.push(`the ${place.kind} ${place.id} in ${folder}: there is another one with this name`)
      else all.set(place.id, place)
    }
  }
  return [...all.values()]
}

/** It tells every chat all of these files. One is the instructions, and the others come
 *  as rules, which every chat gets too: none takes the place of another program's. */
function instructions(): Place[] {
  const { root, config } = antigravityHome()
  const present = [path.join(config, 'AGENTS.md'), path.join(root, 'AGENTS.md'), path.join(config, 'GEMINI.md'), path.join(root, 'GEMINI.md')]
    .filter((file) => fs.existsSync(file) && fs.readFileSync(file, 'utf8').trim())
  const taken = new Set<string>()
  return present.map((from) => {
    const name = path.basename(from)
    const again = taken.has(name)
    taken.add(name)
    if (name === 'AGENTS.md' && !again) return instructionsAt(from)
    const id = again ? name.replace('.md', '-2.md') : name
    return { kind: 'rule', id, from, to: path.join(bridgeHome().rules, id), about: [from] }
  })
}

/** Agents and rules, which are written in another way there. */
async function declarations(context: Context, failed: Failed): Promise<Found[]> {
  const [theirs, own] = [antigravityHome(), bridgeHome()]
  const found: Found[] = []
  const add = async (file: string, make: (text: string) => Found) => {
    try { found.push(make(await fs.promises.readFile(file, 'utf8'))) } catch (error) { failed(file, error) }
  }
  for (const { about } of await entries('agent', theirs.agents, own.agents)) {
    const file = about.find((one) => fs.existsSync(one))
    if (file) await add(file, (text) => {
      const { name = '', ...agent } = agentFrom(text, agentName(file))
      return written(context, { kind: 'agent', id: name, name, to: path.join(own.agents, `${name.replace(/[^\p{L}\p{N}._-]+/gu, '-')}.md`), ...agent })
    })
  }
  for (const { id, from, to } of await pages('rule', theirs.rules, own.rules))
    await add(from, (text) => written(context, { kind: 'rule', id, name: id.replace(/\.md$/i, ''), to, ...ruleFrom(text) }))
  return found
}

const MARKETPLACE = 'antigravity'

/** The plugins of Antigravity as Claude Code would list its own. */
async function pluginLists(choices: Json, failed: Failed): Promise<{ installed: Json; enabledPlugins: Json }> {
  const { plugins: folder } = antigravityHome()
  const plugins: Json = {}
  const enabledPlugins: Json = {}
  for (const entry of await fs.promises.readdir(folder, { withFileTypes: true }).catch(() => [])) {
    const installPath = path.join(folder, entry.name)
    if (!fs.statSync(installPath, { throwIfNoEntry: false })?.isDirectory()) continue
    try {
      const { version } = pluginManifest(installPath)
      const id = `${entry.name}@${MARKETPLACE}`
      put(plugins, id, [{ scope: 'user', installPath, ...(version ? { version } : {}) }])
      const chosen = objectOf(field(choices, entry.name)).enabled
      put(enabledPlugins, id, typeof chosen === 'boolean' ? chosen : !asksForSettings(installPath))
    } catch (error) { failed(installPath, error) }
  }
  return { installed: { version: 2, plugins }, enabledPlugins }
}

function whatStays(settings: Json): string[] {
  const { config } = antigravityHome()
  const has = (...names: string[]) => names.some((name) => settings[name] !== undefined)
  return [
    ...(fs.existsSync(path.join(config, 'hooks.json')) ? ['the hooks: they are written for the calls of Antigravity, and other engines have none of these'] : []),
    ...(['skills.json', 'plugins.json', 'rules.json'].some((name) => fs.existsSync(path.join(config, name))) ? ['the folders named in skills.json, plugins.json and rules.json'] : []),
    ...(has('permissions', 'toolPermission', 'enableTerminalSandbox') ? ['the permissions and the sandbox'] : []),
  ]
}

export async function findInAntigravity(context: Context): Promise<{ found: Found[]; unreadable: SourceList['unreadable']; stays: string[] }> {
  const home = antigravityHome()
  const unreadable: SourceList['unreadable'] = []
  const failed: Failed = (file, error) => { unreadable.push({ file, error: error instanceof Error ? error.message : String(error) }) }
  const read = (file: string): Json => {
    try { return readJsonObject(file) } catch (error) { failed(file, error); return {} }
  }
  const stays = whatStays(read(home.settings))

  const mcpServers: Json = {}
  const mcpOAuth: Json = {}
  const notes = new Map<string, string[]>()
  // The older place first: a connector that is in both is taken from the newer one.
  for (const file of [...home.connectors].reverse()) {
    for (const [name, server] of Object.entries(objectOf(read(file).mcpServers))) {
      if (!isObject(server)) continue
      const connector = connectorFrom(name, server)
      put(mcpServers, name, connector.entry)
      if (connector.registration) put(mcpOAuth, name, connector.registration)
      notes.set(name, connector.notes)
    }
  }

  const { installed, enabledPlugins } = await pluginLists(objectOf(read(home.choices).plugins), failed)
  if (Object.keys(enabledPlugins).length) stays.push('what the plugins saved for themselves')
  const own = bridgeHome()
  const files = [
    ...await fromFolders(home.skills, (folder) => entries('skill', folder, own.skills), stays),
    ...await fromFolders(home.workflows, (folder) => pages('command', folder, own.commands), stays),
    ...instructions(),
  ]
  return {
    found: [
      ...await findPlugins(context, {
        root: home.root, settings: { enabledPlugins }, credentials: {}, marketplaces: {}, installed,
        form: { manifest: pluginManifest, notes: pluginNotes, change: intoClaudeForm },
      }),
      ...await findFiles(context, files, failed),
      ...await declarations(context, failed),
      ...findConnectors(context, { settings: {}, connectors: { mcpServers }, credentials: { mcpOAuth }, notes }),
    ],
    unreadable, stays,
  }
}