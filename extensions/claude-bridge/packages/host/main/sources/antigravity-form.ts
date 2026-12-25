// The files of Antigravity in the form of Claude Code, which is also the form of
// Bridge's own files (the guides on customizations inside agy 1.6.1).
import fs from 'node:fs'
import path from 'node:path'
import { stringify } from 'yaml'
import { extractFrontmatter, frontmatterFields, parseFrontmatter } from '../frontmatter'
import { readJsonObject } from '../json-settings'
import { connectorOf } from './codex-form'
import { isObject, objectOf, put, type Json } from './found'

const CONNECTOR_FIELDS = ['command', 'args', 'env', 'cwd', 'url', 'serverUrl', 'headers', 'oauth', 'disabled', 'type']

/** `plugin`: a server of a plugin runs in the folder of the plugin, and is told of it. */
export function connectorFrom(name: string, server: Json, plugin = false): ReturnType<typeof connectorOf> {
  const { command, args, env, cwd, url, serverUrl, headers, oauth, disabled } = server
  const { clientId, clientSecret } = objectOf(oauth)
  const folder = '${CLAUDE_PLUGIN_ROOT}'
  const place = plugin && !path.isAbsolute(String(cwd ?? '')) ? path.posix.join(folder, String(cwd ?? '')) : cwd
  const connector = connectorOf(name, {
    ...Object.fromEntries(Object.entries(server).filter(([key]) => !CONNECTOR_FIELDS.includes(key))), // named as lost
    ...(url ?? serverUrl
      ? { url: url ?? serverUrl, http_headers: headers, oauth: clientId ? { client_id: clientId, client_secret: clientSecret } : undefined }
      : { command, args, env: plugin ? { PLUGIN_ROOT: folder, PLUGIN_DATA: '${CLAUDE_PLUGIN_DATA}', ...objectOf(env) } : env, cwd: place }),
    ...(disabled === true ? { enabled: false } : {}),
  })
  if (plugin) connector.entry = JSON.parse(JSON.stringify(connector.entry).replaceAll('${PLUGIN_', '${CLAUDE_PLUGIN_'))
  return connector
}

/** What a declaration becomes, and what it loses. */
export interface Converted { text: string; name?: string; description?: string; notes: string[]; off?: boolean }

const body = (text: string): string => text.replace(/^\uFEFF?---\s*\n[\s\S]*?\n---[^\n]*\n?/, '').trim()
const declared = (fields: Json, text: string): string => `---\n${stringify(fields, { lineWidth: 0 })}---\n\n${text}\n`

const TOOLS: Record<string, string[]> = {
  read_file: ['Read', 'Glob', 'Grep'], view_file: ['Read'], list_dir: ['Glob'], grep_search: ['Grep'],
  edit_file: ['Edit'], write_file: ['Write'], run_command: ['Bash'], manage_task: ['Bash'],
  search_web: ['WebSearch', 'WebFetch'], read_url: ['WebFetch'],
}
/** What Antigravity gives an agent that names no tools. */
const USUAL_TOOLS = ['read_file']
const AGENT_FIELDS = new Set(['name', 'description', 'tools', 'subagent', 'mainAgent'])

export function agentFrom(source: string, fallback: string): Converted {
  const fields = frontmatterFields(source)
  const all = parseFrontmatter(extractFrontmatter(source) ?? '')
  const name = fields.text('name')?.trim() || fallback
  const description = fields.text('description')
  const wanted = fields.list('tools') ?? USUAL_TOOLS
  const unknown = wanted.filter((tool) => tool !== '*' && !Object.hasOwn(TOOLS, tool))
  const tools = [...new Set(wanted.flatMap((tool) => Object.hasOwn(TOOLS, tool) ? TOOLS[tool]! : []))]
  const lost = Object.keys(all).filter((key) => !AGENT_FIELDS.has(key) && !(key === 'model' && all.model === 'inherit'))
  return {
    name, description,
    text: declared({ name, ...(description ? { description } : {}), ...(wanted.includes('*') ? {} : { tools: tools.join(', ') }) }, body(source)),
    notes: [
      ...(unknown.length ? [`Comes without the tools ${unknown.join(', ')}: Bridge has none with such names`] : []),
      ...(lost.length ? [`Comes without ${lost.join(', ')}: these are settings of Antigravity`] : []),
    ],
  }
}

export function ruleFrom(source: string): Converted {
  const fields = frontmatterFields(source)
  const trigger = fields.text('trigger') ?? 'always_on'
  const paths = trigger === 'glob' ? (fields.text('globs') ?? '').split(',').map((glob) => glob.trim()).filter(Boolean) : []
  const description = fields.text('description')
  const kept = { ...(description ? { description } : {}), ...(paths.length ? { paths } : {}) }
  const asked = { model_decision: 'the model found it useful', manual: 'you named it' }[trigger]
  return {
    description, off: trigger === 'manual' || undefined,
    text: Object.keys(kept).length ? declared(kept, body(source)) : `${body(source)}\n`,
    notes: asked ? [`Antigravity gave it when ${asked}, in Bridge every chat gets it`] : [],
  }
}

const MANIFESTS = ['plugin.json', '.antigravity-plugin/plugin.json']
const CLAUDE_MANIFEST = '.claude-plugin/plugin.json'

/** One that was imported from Claude Code may have its form already. */
export const isClaudeForm = (folder: string): boolean => fs.existsSync(path.join(folder, CLAUDE_MANIFEST))

export function pluginManifest(folder: string): Json {
  const file = [CLAUDE_MANIFEST, ...MANIFESTS].map((name) => path.join(folder, name)).find((one) => fs.existsSync(one))
  return file ? readJsonObject(file) : {}
}

const serversOf = (folder: string): Array<[string, ReturnType<typeof connectorOf>]> =>
  Object.entries(objectOf(readJsonObject(path.join(folder, 'mcp_config.json')).mcpServers))
    .flatMap(([name, server]) => isObject(server) ? [[name, connectorFrom(name, server, true)]] : [])

const markdownIn = async (folder: string): Promise<string[]> =>
  (await fs.promises.readdir(folder, { withFileTypes: true, recursive: true }).catch(() => []))
    .filter((entry) => entry.isFile() && /\.md$/i.test(entry.name)).map((entry) => path.join(entry.parentPath, entry.name)).sort()

/** The parts of a plugin that get another form: `[file, what it becomes]`. */
async function declarations(folder: string): Promise<Array<[string, Converted]>> {
  const read = async (kind: string, how: (text: string, file: string) => Converted): Promise<Array<[string, Converted]>> =>
    Promise.all((await markdownIn(path.join(folder, kind))).map(async (file) => [file, how(await fs.promises.readFile(file, 'utf8'), file)]))
  return [...await read('agents', (text, file) => agentFrom(text, agentName(file))), ...await read('rules', ruleFrom)]
}

/** `reviewer.md` and `reviewer/agent.md` are both the agent `reviewer`. */
export const agentName = (file: string): string =>
  /^agent\.md$/i.test(path.basename(file)) ? path.basename(path.dirname(file)) : path.basename(file).replace(/\.md$/i, '')

/** What is different in Bridge about a plugin. */
export async function pluginNotes(folder: string): Promise<string[]> {
  if (isClaudeForm(folder)) return []
  return [...new Set([
    ...(fs.existsSync(path.join(folder, 'hooks.json')) ? ['Comes without its hooks: they are written for the calls of Antigravity'] : []),
    ...serversOf(folder).flatMap(([name, { notes }]) => notes.map((note) => `${name}: ${note}`)),
    ...(await declarations(folder)).flatMap(([file, { notes }]) => notes.map((note) => `${path.basename(file)}: ${note}`)),
  ])]
}

/** Gives a copy of a plugin the form of Claude Code. */
export async function intoClaudeForm(copy: string): Promise<void> {
  if (isClaudeForm(copy)) return
  const { name, version, description } = pluginManifest(copy)
  const mcpServers: Json = {}
  for (const [server, { entry }] of serversOf(copy)) put(mcpServers, server, entry)
  for (const [file, { text }] of await declarations(copy)) await fs.promises.writeFile(file, text)
  await fs.promises.mkdir(path.join(copy, '.claude-plugin'), { recursive: true })
  await fs.promises.writeFile(path.join(copy, CLAUDE_MANIFEST),
    JSON.stringify({ name, version, description, ...(Object.keys(mcpServers).length ? { mcpServers } : {}) }, null, 2))
}