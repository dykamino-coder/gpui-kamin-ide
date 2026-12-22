// What each synced plugin gives each engine, from the account's snapshot and
// without a chat: its skills, its hooks with the reason one will not run on an
// engine (the same selection a chat makes), its agents with what each engine
// carries of them, and the versions of the server and each engine's CLI.
import fs from 'node:fs'
import path from 'node:path'
import type { Hono } from 'hono'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type {
  AgentEngineSupport,
  CompatibilityReport,
  PluginAgentCompatibility,
  PluginCompatibility,
  PluginHookCompatibility,
} from '@kamin/bridge-contracts/plugin-compatibility'
import { VERSION } from '../config'
import { manifestFieldsNotCarried } from '@kamin/bridge-contracts/plugin-manifest'
import { codexRoleReport } from '../codex/agent-roles'
import { AGENT_ENGINES } from '../engine/engines'
import { engineCliStatus } from '../engine/cli-status'
import { selectEngineHooks } from '../hooks/hook-capabilities'
import { mergeClientHooks } from '../hooks/source-merger'
import type { HookHandler, HookMatcher, HookSource } from '../hooks/types'
import { antigravityAgentReport } from '../pty/antigravity-agent'
import { engineDriver } from '../pty/engine-drivers'
import { userConfigSnapshot } from '../pty/user-config-snapshot'
import { parseUserFrontmatter } from '../user-frontmatter'
import { requireOwnedToken } from './routes'

/** Fields Claude ignores in a plugin's agent (code.claude.com, plugin components). */
const CLAUDE_PLUGIN_IGNORED = ['permissionMode', 'hooks', 'mcpServers', 'initialPrompt']

/** How each engine takes an agent file. Claude reads it natively; ChatGPT gets a
 *  role (codex/agent-roles.ts); Antigravity gets a subagent (pty/antigravity-agent.ts). */
const AGENT_SUPPORT: Partial<Record<AgentEngineId, (meta: Record<string, unknown>) => AgentEngineSupport>> = {
  claude: (meta) => ({
    runs: true,
    notCarried: CLAUDE_PLUGIN_IGNORED.filter((key) => meta[key] !== undefined).map(
      (key) => `${key} (Claude ignores it in a plugin's agent)`,
    ),
    ...limitOf(meta),
  }),
  codex: (meta) => supported(() => codexRoleReport(meta)),
  antigravity: (meta) => supported(() => antigravityAgentReport(meta)),
}

/** An engine whose conversion throws does not offer the agent, for that reason. */
function supported(convert: () => Pick<AgentEngineSupport, 'limit' | 'notCarried'>): AgentEngineSupport {
  try {
    const { limit, notCarried } = convert()
    return { runs: true, notCarried, ...(limit ? { limit } : {}) }
  } catch (error) {
    return { runs: false, reason: error instanceof Error ? error.message : String(error), notCarried: [] }
  }
}

/** The agent's own tool lists, as written: Claude holds them natively. */
function limitOf(meta: Record<string, unknown>): Pick<AgentEngineSupport, 'limit'> {
  try {
    const { limit } = codexRoleReport({ tools: meta.tools, disallowedTools: meta.disallowedTools }, 'mcp__user-tools__')
    return limit ? { limit } : {}
  } catch {
    return {}
  }
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

function entries(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
}

function summaryOf(handler: HookHandler): string {
  const text =
    (handler as { command?: string; url?: string; prompt?: string }).command ??
    (handler as { url?: string }).url ??
    (handler as { prompt?: string }).prompt ??
    handler.type
  return text.length > 120 ? `${text.slice(0, 117)}...` : text
}

/** Each plugin hook handler, with whether it runs on each engine and why not. */
function pluginHooks(settings: string[], pluginsFile: string): Map<string, PluginHookCompatibility[]> {
  const merged = mergeClientHooks(undefined, settings, pluginsFile)
  const sourceOf = (group: HookMatcher): HookSource => merged.sourceByMatcher.get(group) ?? { kind: 'user' }
  const refused = new Map<AgentEngineId, Map<HookHandler, string>>()
  for (const engine of AGENT_ENGINES) {
    const reasons = new Map<HookHandler, string>()
    for (const notice of selectEngineHooks(engine, merged.hooks, sourceOf).notices)
      reasons.set(notice.handler, notice.reason)
    refused.set(engine, reasons)
  }
  const byPlugin = new Map<string, PluginHookCompatibility[]>()
  for (const [event, groups] of Object.entries(merged.hooks) as [string, HookMatcher[]][])
    for (const group of groups ?? []) {
      const source = sourceOf(group)
      if (source.kind !== 'plugin') continue
      for (const handler of group.hooks) {
        const engines = Object.fromEntries(
          AGENT_ENGINES.map((engine) => {
            const reason = refused.get(engine)?.get(handler)
            if (reason) return [engine, { runs: false, reason }]
            // A synced change reaches open chats (refresh-configurations.ts), unless the driver says otherwise.
            const newChatsOnly = engineDriver(engine).userConfiguration?.hookInOpenChats?.(event, handler) === false
            return [engine, { runs: true, ...(newChatsOnly ? { newChatsOnly } : {}) }]
          }),
        )
        const rows = byPlugin.get(source.pluginId) ?? []
        rows.push({ event, ...(group.matcher ? { matcher: group.matcher } : {}), summary: summaryOf(handler), engines })
        byPlugin.set(source.pluginId, rows)
      }
    }
  return byPlugin
}

function pluginAgents(root: string, namespace: string): PluginAgentCompatibility[] {
  const out: PluginAgentCompatibility[] = []
  const walk = (dir: string) => {
    for (const entry of entries(dir)) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(file)
      else if (entry.isFile() && entry.name.endsWith('.md')) {
        let meta: Record<string, unknown> = {}
        try {
          meta = parseUserFrontmatter(fs.readFileSync(file, 'utf8'), file).meta
        } catch {
          // An unreadable frontmatter: every engine reads the file without its fields.
        }
        const own = typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : entry.name.slice(0, -3)
        const engines = Object.fromEntries(
          AGENT_ENGINES.flatMap((engine) => {
            const support = AGENT_SUPPORT[engine]
            return support ? [[engine, support(meta)]] : []
          }),
        )
        out.push({ name: `${namespace}${own}`, engines })
      }
    }
  }
  walk(path.join(root, 'agents'))
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/** The compatibility report of the account `tokenHash` (and project `cwd`, when given). */
export async function pluginCompatibility(tokenHash: string, cwd?: string): Promise<CompatibilityReport> {
  const snapshot = userConfigSnapshot(tokenHash, cwd)
  const hooks = pluginHooks(snapshot.settings, snapshot.plugins)
  const index = readJson(snapshot.plugins)
  const plugins: PluginCompatibility[] = []
  for (const item of Array.isArray(index) ? index : []) {
    const { id, dirName } = (item ?? {}) as { id?: unknown; dirName?: unknown }
    if (typeof id !== 'string' || typeof dirName !== 'string') continue
    const root = path.join(snapshot.pluginRoot, dirName)
    const manifest = (readJson(path.join(root, '.claude-plugin', 'plugin.json')) ?? {}) as Record<string, unknown>
    const name = typeof manifest.name === 'string' ? manifest.name : id
    const notCarried = manifestFieldsNotCarried(manifest)
    plugins.push({
      id,
      name,
      ...(typeof manifest.version === 'string' ? { version: manifest.version } : {}),
      ...(notCarried.length ? { notCarried } : {}),
      skills: entries(path.join(root, 'skills'))
        .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(root, 'skills', entry.name, 'SKILL.md')))
        .map((entry) => entry.name)
        .sort(),
      hooks: hooks.get(id) ?? [],
      agents: pluginAgents(root, `${name}:`),
    })
  }
  const statuses = await Promise.all(AGENT_ENGINES.map(async (engine) => [engine, await engineCliStatus(engine)]))
  const project = !!snapshot.project && fs.existsSync(path.join(snapshot.project, 'plugins.json'))
  return {
    scope: { kind: project ? 'project' : 'user', ...(cwd ? { cwd } : {}) },
    plugins: plugins.sort((a, b) => a.name.localeCompare(b.name)),
    versions: { server: VERSION, engines: Object.fromEntries(statuses) },
  }
}

/** `GET /api/sync/:tokenId/compatibility`: the token's own bearer reads its report. */
export function registerCompatibilityRoute(api: Hono): void {
  api.get('/api/sync/:tokenId/compatibility', async (c) => {
    const authError = await requireOwnedToken(c)
    if (authError) return authError
    return c.json(await pluginCompatibility(c.req.param('tokenId'), c.req.query('cwd') || undefined))
  })
}
