// The monitors a plugin declares: `monitors/monitors.json`, or what its
// plugin.json names in `experimental.monitors` (the older top-level `monitors`
// is accepted).
//
//   [
//     { "name": "deploy", "command": "${CLAUDE_PLUGIN_ROOT}/poll.sh",
//       "description": "Polls deploy status", "when": "always" },
//     { "name": "log", "command": "tail -F ./errors.log",
//       "description": "Tails app error log", "when": "on-skill-invoke:debug" }
//   ]
import fs from 'fs'
import path from 'path'

export interface MonitorDeclaration {
  name: string
  command: string
  description: string
  /** `always`, or `on-skill-invoke:<skill>`. */
  when: string
}

const fields = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
const text = (value: unknown) => (typeof value === 'string' ? value : '')

function declaration(value: unknown): MonitorDeclaration | undefined {
  const { name, command, description, when } = fields(value)
  if (!text(name) || !text(command)) return undefined
  return { name: text(name), command: text(command), description: text(description), when: text(when) || 'always' }
}

export async function monitorDeclarations(
  pluginRoot: string,
  manifest: Record<string, unknown>,
): Promise<MonitorDeclaration[]> {
  const readFile = async (ref: string): Promise<unknown[]> => {
    const file = path.resolve(pluginRoot, ref)
    const relative = path.relative(pluginRoot, file)
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return []
    try {
      const parsed: unknown = JSON.parse(await fs.promises.readFile(file, 'utf-8'))
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }
  const declared = fields(manifest.experimental).monitors ?? manifest.monitors ?? 'monitors/monitors.json'
  const listed: unknown[] = Array.isArray(declared) ? declared : typeof declared === 'string' ? [declared] : []
  const rows = await Promise.all(listed.map((item) => (typeof item === 'string' ? readFile(item) : [item])))
  return rows.flat().flatMap((row) => declaration(row) ?? [])
}

const ON_SKILL = 'on-skill-invoke:'
const skillOf = ({ when }: MonitorDeclaration) => (when.startsWith(ON_SKILL) ? when.slice(ON_SKILL.length).trim() : '')
const TRIGGER_COMMAND = '__bridge_monitor_start__:'

/** A synthetic PreToolUse(Skill) hook for each monitor a skill starts. Its
 *  command never reaches a shell: the host reads it back with `monitorTrigger`. */
export async function buildMonitorTriggerHooks(
  pluginRoot: string,
  manifest: Record<string, unknown>,
  pluginId: string,
): Promise<Record<string, unknown[]>> {
  const hooks: unknown[] = []
  for (const declared of await monitorDeclarations(pluginRoot, manifest)) {
    const skill = skillOf(declared)
    if (!skill) continue
    const token = [pluginId, declared.name, skill].map((value) => Buffer.from(value).toString('base64url')).join(':')
    hooks.push({ type: 'command', command: TRIGGER_COMMAND + token, host: 'local', timeout: 5 })
  }
  return hooks.length ? { PreToolUse: [{ matcher: 'Skill', hooks }] } : {}
}

export const isMonitorTrigger = (command: string) => command.startsWith(TRIGGER_COMMAND)

/** The monitor a trigger command starts, when the hook's tool call runs its skill. */
export function monitorTrigger(command: string, payload: Record<string, unknown>) {
  const [pluginId, name, skill, ...rest] = command
    .slice(TRIGGER_COMMAND.length)
    .split(':')
    .map((value) => Buffer.from(value, 'base64url').toString('utf-8'))
  if (!pluginId || !name || !skill || rest.length) return undefined
  const input = fields(payload.tool_input)
  const invoked = [input.skill, input.name, input.command].map(text).find(Boolean)
  // A plugin's skill is also invoked as `<plugin>:<skill>`.
  if (invoked !== skill && invoked?.slice(invoked.lastIndexOf(':') + 1) !== skill) return undefined
  return { pluginId, starts: (declared: MonitorDeclaration) => declared.name === name && skillOf(declared) === skill }
}
