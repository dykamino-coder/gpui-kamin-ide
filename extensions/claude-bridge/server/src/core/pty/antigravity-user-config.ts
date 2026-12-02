import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { config as serverConfig } from '../config'
import { parse, stringify } from 'yaml'
import { engineDescriptor } from '../engine/engines'
import { replaceSkillsOverlay } from './skills-snapshot'
import { userConfigSnapshot } from './user-config-snapshot'
import { sessionInstructions } from './session-instructions'
import { sessionToolCatalog } from './mcp-session-catalog'
import { registerAntigravityHooks } from '../hooks/antigravity-hooks'
import type { PtySession } from './types'

type Metadata = Record<string, unknown>
const record = (value: unknown): value is Metadata => !!value && typeof value === 'object' && !Array.isArray(value)

function markdown(text: string): { meta: Metadata; body: string } {
  text = text.replaceAll('mcp__user-tools__', engineDescriptor('antigravity').mcpToolPrefix)
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)
  if (!match) return { meta: {}, body: text }
  const meta: unknown = parse(match[1]!, { maxAliasCount: 50 })
  if (!record(meta)) throw new Error('Invalid configuration frontmatter: expected a mapping')
  return { meta, body: text.slice(match[0].length) }
}

function write(file: string, meta: Metadata, body: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.writeFileSync(file, `---\n${stringify(meta)}---\n${body}`, { mode: 0o600 })
}

function walk(dir: string, visit: (file: string, relative: string) => void, prefix = ''): void {
  if (!fs.existsSync(dir)) return
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(file, visit, relative)
    else if (entry.isFile()) visit(file, relative)
  }
}

/** Orchestration stays native; every child tool still passes the shared relay. */
export function configuredAntigravityAgentTool(settingsDir: string, call: unknown): boolean {
  if (!record(call)) return false
  const management = call.name === 'manage_subagents' || call.name === 'send_message'
  if (!management && (call.name !== 'invoke_subagent' || !record(call.args))) return false
  const names = new Set<unknown>()
  const visit = (file: string) => {
    if (file.endsWith('.md')) names.add(markdown(fs.readFileSync(file, 'utf8')).meta.name)
  }
  walk(path.join(settingsDir, '.agents', 'agents'), visit)
  const plugins = path.join(settingsDir, '.bridge-agy-plugins')
  if (fs.existsSync(plugins))
    for (const entry of fs.readdirSync(plugins, { withFileTypes: true }))
      if (entry.isDirectory()) walk(path.join(plugins, entry.name, 'agents'), visit)
  return management ? names.size > 0 : record(call.args) && names.has(call.args.TypeName)
}

function nameOf(relative: string): string {
  return relative
    .replace(/(?:\/SKILL|\/agent)?\.md$/i, '')
    .replaceAll('/', '-')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
}

function description(meta: Metadata, body: string, name: string): string {
  return typeof meta.description === 'string' && meta.description.trim()
    ? meta.description
    : body
        .split(/\r?\n/)
        .find((line) => line.trim())
        ?.replace(/^#+\s*/, '')
        .slice(0, 240) || name
}

function expandBraces(pattern: string, budget = { remaining: 256 }): string[] {
  const match = /\{([^{}]+)\}/.exec(pattern)
  if (!match) {
    if (--budget.remaining < 0) throw new Error('Too many expanded rule globs; split the paths list')
    return [pattern]
  }
  const choices = match[1]!.split(',')
  if (choices.length < 2)
    throw new Error(`Unsupported rule glob: ${pattern}. Replace braces with an explicit paths list.`)
  return choices.flatMap((choice) =>
    expandBraces(pattern.slice(0, match.index) + choice + pattern.slice(match.index + match[0].length), budget),
  )
}

function convert(root: string, commands: string, availableTools: string[], endpoint: PtySession['mcpEndpoint']): void {
  // agy 1.5.21's embedded migration guide: commands become invocable skills;
  // skills require name + description, agents subagent/mainAgent, rules trigger.
  walk(path.join(root, 'skills'), (file, relative) => {
    const flat = !relative.includes('/') && /\.md$/i.test(relative)
    if (!flat && !/\/skill\.md$/i.test(relative)) return
    const { meta, body } = markdown(fs.readFileSync(file, 'utf8'))
    const name = flat ? nameOf(relative) : path.basename(path.dirname(file))
    const target = flat ? path.join(root, 'skills', name, 'SKILL.md') : path.join(path.dirname(file), 'SKILL.md')
    if (flat && fs.existsSync(target)) throw new Error(`Duplicate Antigravity skill: ${name}`)
    if (target !== file) fs.rmSync(file)
    write(
      target,
      {
        ...meta,
        name,
        description: description(meta, body, name),
        ...(meta['user-invocable'] === false ? { 'disable-slash-command': true } : {}),
      },
      body,
    )
  })
  walk(commands, (file, relative) => {
    if (!relative.endsWith('.md')) return
    const { meta, body } = markdown(fs.readFileSync(file, 'utf8'))
    const name = nameOf(relative)
    const target = path.join(root, 'skills', name, 'SKILL.md')
    if (fs.existsSync(target)) throw new Error(`Command and skill share the Antigravity name: ${name}`)
    write(
      target,
      { name, description: description(meta, body, name) },
      `Apply this command to the user's arguments. Resolve $ARGUMENTS and {{args}} as the complete argument string, and $1, $2, etc. as positional arguments.\n\n${body}`,
    )
  })
  walk(path.join(root, 'agents'), (file, relative) => {
    if (!relative.endsWith('.md')) return
    const { meta, body } = markdown(fs.readFileSync(file, 'utf8'))
    const name = typeof meta.name === 'string' ? meta.name : nameOf(relative)
    const tools =
      typeof meta.tools === 'string'
        ? meta.tools.split(/[,\s]+/)
        : Array.isArray(meta.tools)
          ? meta.tools
          : availableTools
    const excluded =
      typeof meta.disallowedTools === 'string'
        ? meta.disallowedTools.split(/[,\s]+/)
        : Array.isArray(meta.disallowedTools)
          ? meta.disallowedTools
          : []
    const bare = (tool: string) => tool.replace(/^mcp__user-tools__|^mcp_bridge_/, '')
    const allowed = tools
      .flatMap((tool) => (tool === '*' ? availableTools : [tool]))
      .filter((tool): tool is string => typeof tool === 'string' && !!tool && !excluded.includes(tool))
      .map(bare)
      .filter((tool) => !excluded.some((item) => typeof item === 'string' && bare(item) === tool))
    // AgentFrontmatter.McpServers is a sequence of inline McpServerYaml values.
    // MCP names are not native component names in the tools field (agy 1.5.21).
    const native: Metadata = {
      name,
      description: description(meta, body, name),
      subagent: true,
      mainAgent: false,
      tools: [],
      excludeDefaultComponents: true,
      inheritMcp: false,
      mcpServers:
        endpoint && allowed.length
          ? [
              {
                name: 'bridge',
                serverUrl: `http://127.0.0.1:${serverConfig.port}/mcp/${endpoint.id}`,
                headers: { Authorization: `Bearer ${endpoint.token}` },
                enabledTools: allowed,
                tools: Object.fromEntries(allowed.map((tool) => [tool, { eager: true }])),
              },
            ]
          : [],
    }
    write(file, native, body)
  })
  walk(path.join(root, 'rules'), (file) => {
    if (!file.endsWith('.md')) return
    const { meta, body } = markdown(fs.readFileSync(file, 'utf8'))
    const paths = typeof meta.paths === 'string' ? [meta.paths] : Array.isArray(meta.paths) ? meta.paths : []
    const patterns = paths
      .filter((item): item is string => typeof item === 'string')
      .flatMap((pattern) => expandBraces(pattern))
      .map((item) => (item.startsWith('/') || item.startsWith('**/') ? item : `**/${item}`))
    const native = patterns.length ? { trigger: 'glob', globs: patterns.join(',') } : { trigger: 'always_on' }
    if (Buffer.byteLength(body, 'utf8') > 24_000)
      throw new Error('Antigravity rules are limited to 24000 bytes per file; split the rule')
    write(file, native, body)
  })
}

/** Rebuild owned trees only; MCP credentials and the shared agy HOME stay separate. */
export function refreshAntigravityUserConfiguration(session: PtySession): boolean {
  const { settingsDir, bearerHash, cwd } = session
  if (!bearerHash) return false
  const fingerprint = () => {
    const hash = crypto.createHash('sha256')
    for (const component of ['.agents/skills', '.agents/agents', '.agents/rules', '.bridge-agy-plugins'])
      walk(path.join(settingsDir, component), (file, relative) =>
        hash.update(JSON.stringify([component, relative, fs.readFileSync(file, 'utf8')])),
      )
    return hash.digest('hex')
  }
  const before = fingerprint()
  const snapshot = userConfigSnapshot(bearerHash, cwd)
  // Validate guards before replacing discoverable assets. A bad live upload
  // also makes subsequent tool requests fail closed until a valid refresh.
  registerAntigravityHooks(session)
  const availableTools = sessionToolCatalog({
    registeredTools: session.registeredTools ?? session.launchConfig?.carryRegistrations?.registeredTools ?? [],
    host: session.host ?? session.launchConfig?.host,
    engine: 'antigravity',
  }).tools.map((tool) => tool.name)
  fs.mkdirSync(settingsDir, { recursive: true, mode: 0o700 })
  const stage = fs.mkdtempSync(path.join(settingsDir, '.agy-config-'))
  try {
    for (const component of ['skills', 'agents', 'commands', 'rules'])
      snapshot.overlay(path.join(stage, component), component)
    convert(stage, path.join(stage, 'commands'), availableTools, session.mcpEndpoint)
    const workspace = path.join(settingsDir, '.agents')
    const plugins = path.join(snapshot.user, 'plugins')
    const pluginStage = path.join(stage, 'plugins')
    if (fs.existsSync(plugins)) {
      for (const entry of fs.readdirSync(plugins, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const source = path.join(plugins, entry.name)
        const target = path.join(pluginStage, entry.name)
        fs.mkdirSync(target, { recursive: true })
        const manifest: unknown = JSON.parse(fs.readFileSync(path.join(source, '.claude-plugin/plugin.json'), 'utf8'))
        if (!record(manifest)) throw new Error('Invalid synced plugin manifest')
        fs.writeFileSync(
          path.join(target, 'plugin.json'),
          JSON.stringify({
            name: manifest.name,
            version: manifest.version || '0.0.0',
            description: manifest.description,
          }),
        )
        for (const component of ['skills', 'agents', 'commands', 'rules'])
          replaceSkillsOverlay(path.join(target, component), path.join(source, component))
        convert(target, path.join(target, 'commands'), availableTools, session.mcpEndpoint)
      }
    }
    const pluginRoot = path.join(settingsDir, '.bridge-agy-plugins')
    for (const component of ['skills', 'agents', 'rules'])
      replaceSkillsOverlay(path.join(workspace, component), path.join(stage, component))
    replaceSkillsOverlay(pluginRoot, pluginStage)
    fs.mkdirSync(workspace, { recursive: true })
    fs.writeFileSync(
      path.join(workspace, 'plugins.json'),
      JSON.stringify({
        entries: fs.existsSync(pluginRoot)
          ? fs.readdirSync(pluginRoot).map((name) => ({ path: path.join(pluginRoot, name) }))
          : [],
      }),
    )
    if (session.launchConfig)
      fs.writeFileSync(path.join(settingsDir, 'GEMINI.md'), sessionInstructions(session.launchConfig, 'antigravity'), {
        mode: 0o600,
      })
    return before !== fingerprint()
  } finally {
    fs.rmSync(stage, { recursive: true, force: true })
  }
}
