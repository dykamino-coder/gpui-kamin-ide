// The user's configured agents as ChatGPT agent roles. Claude reads them
// natively from its synced `agents/` folder and Antigravity gets them converted
// into its subagent format (antigravity-user-config.ts); codex gets the same
// list, from the same authenticated snapshot and with the same precedence
// (project over user, plugin agents namespaced as Claude names them), as roles
// it offers its spawn tool (refs codex agent-roles: `[agents.<name>]` with a
// description and a role `config_file`). A role can only shape the child's
// instructions: codex roles cannot change its tools, so a child keeps the
// parent's Bridge MCP tools whatever the agent's `tools` say.
import fs from 'node:fs'
import path from 'node:path'
import { parseUserFrontmatter } from '../user-frontmatter'
import { engineDescriptor } from '../engine/engines'
import { userConfigSnapshot } from '../pty/user-config-snapshot'
import type { ConfigurationRejection } from '../pty/skills-snapshot'
import { renderToml, type TomlTable } from './config-toml'

/** Where a session's role files live; codex reads a role's file when it spawns. */
export const ROLE_DIR = '.bridge-codex-agents'

/** Keys of codex's `[agents]` table itself (refs codex config_toml AgentsToml):
 *  roles share the table, so an agent cannot take these names. */
const AGENTS_SETTINGS = new Set([
  'enabled',
  'max_concurrent_threads_per_session',
  'max_threads',
  'max_depth',
  'default_subagent_model',
  'default_subagent_reasoning_effort',
  'job_max_runtime_seconds',
  'interrupt_message',
])

interface AgentSource {
  file: string
  namespace: string
}

function walk(dir: string, visit: (file: string) => void): void {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(file, visit)
    else if (entry.isFile() && entry.name.endsWith('.md')) visit(file)
  }
}

function sources(tokenHash: string, cwd: string): AgentSource[] {
  const snapshot = userConfigSnapshot(tokenHash, cwd)
  // The project's file wins over the user's at the same place, as in the
  // overlay every engine receives.
  const byRelative = new Map<string, string>()
  for (const root of [snapshot.user, ...(snapshot.project ? [snapshot.project] : [])]) {
    const dir = path.join(root, 'agents')
    walk(dir, (file) => byRelative.set(path.relative(dir, file), file))
  }
  const found: AgentSource[] = [...byRelative.values()].map((file) => ({ file, namespace: '' }))
  let plugins: fs.Dirent[] = []
  try {
    plugins = fs.readdirSync(snapshot.pluginRoot, { withFileTypes: true })
  } catch {
    // No plugins synchronized.
  }
  for (const plugin of plugins) {
    if (!plugin.isDirectory()) continue
    const root = path.join(snapshot.pluginRoot, plugin.name)
    let name: unknown
    try {
      name = JSON.parse(fs.readFileSync(path.join(root, '.claude-plugin', 'plugin.json'), 'utf8')).name
    } catch {
      continue
    }
    if (typeof name !== 'string' || !/^[\w-]+$/.test(name)) continue
    walk(path.join(root, 'agents'), (file) => found.push({ file, namespace: `${name}:` }))
  }
  return found
}

function describe(meta: Record<string, unknown>, body: string, name: string): string {
  if (typeof meta.description === 'string' && meta.description.trim()) return meta.description.trim()
  const line = body.split(/\r?\n/).find((text) => text.trim())
  return (
    line
      ?.replace(/^#+\s*/, '')
      .trim()
      .slice(0, 240) || name
  )
}

/**
 * Writes the session's role files and returns the thread `config` that
 * declares them. `reject`: one malformed agent is reported and skipped.
 */
export function codexAgentRoles(
  session: { bearerHash?: string; cwd: string; settingsDir: string },
  reject?: ConfigurationRejection,
): TomlTable {
  if (!session.bearerHash) return {}
  const prefix = engineDescriptor('codex').mcpToolPrefix
  const roles: TomlTable = {}
  const files: Array<[string, string]> = []
  for (const source of sources(session.bearerHash, session.cwd)) {
    try {
      const text = fs.readFileSync(source.file, 'utf8').replaceAll('mcp__user-tools__', prefix)
      const { meta, body } = parseUserFrontmatter(text, source.file)
      const own =
        typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : path.basename(source.file, '.md')
      const name = source.namespace + own
      if (roles[name]) throw new Error(`Another agent is already named ${name}`)
      if (AGENTS_SETTINGS.has(name)) throw new Error(`${name} is a ChatGPT agents setting, not an agent name`)
      const description = describe(meta, body, name)
      const file = path.join(session.settingsDir, ROLE_DIR, `role-${files.length}.toml`)
      files.push([
        file,
        renderToml({ name, description, ...(body.trim() ? { developer_instructions: body.trim() } : {}) }),
      ])
      roles[name] = { description, config_file: file }
    } catch (error) {
      reject?.(source.file, error)
    }
  }
  publish(path.join(session.settingsDir, ROLE_DIR), files)
  return files.length ? { agents: roles } : {}
}

/** Replaces the role folder whole: a removed agent leaves no file behind. */
function publish(dir: string, files: Array<[string, string]>): void {
  fs.mkdirSync(path.dirname(dir), { recursive: true })
  const stage = fs.mkdtempSync(`${dir}.staging-`)
  try {
    for (const [file, text] of files) fs.writeFileSync(path.join(stage, path.basename(file)), text, { mode: 0o600 })
    fs.rmSync(dir, { recursive: true, force: true })
    fs.renameSync(stage, dir)
  } catch (error) {
    fs.rmSync(stage, { recursive: true, force: true })
    throw error
  }
}
