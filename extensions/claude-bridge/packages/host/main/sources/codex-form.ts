// The settings of Codex in the form of Claude Code, which is also the form of
// Bridge's own files (codex-rs: config/src/mcp_types.rs, hooks/src, agent-roles).
import fs from 'node:fs'
import path from 'node:path'
import { parse, TomlError } from 'smol-toml'
import { stringify } from 'yaml'
import { isHookEvent } from '@kamin/bridge-contracts/hook-events'
import { field, held, objectOf, put, type Failed, type Json } from './found'
import type { AboutHook } from './settings'
import { isRecord } from '@kamin/bridge-contracts/is-record'

const windows = process.platform === 'win32'
const listOf = (value: unknown): unknown[] => Array.isArray(value) ? value : []
const textOf = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value : undefined

/** Missing: an empty one. */
export function readToml(file: string): Json {
  let text: string
  try { text = fs.readFileSync(file, 'utf8') } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw error
  }
  try { return JSON.parse(JSON.stringify(parse(text))) } catch (error) {
    // The message of the parser quotes the line, and there may be a key in it.
    throw new Error(error instanceof TomlError ? `Line ${error.line} is not valid TOML.` : 'It is not valid TOML.')
  }
}

const reference = (variable: unknown): string => `\${${variable}}`

const CONNECTOR_FIELDS = new Set(['command', 'args', 'env', 'env_vars', 'cwd', 'url', 'http_headers', 'env_http_headers', 'bearer_token_env_var', 'enabled', 'oauth', 'name'])

/** `registration`: the client the person registered with the service. */
export function connectorOf(name: string, server: Json): { entry: Json; notes: string[]; registration?: Json } {
  const off = server.enabled === false ? { disabled: true } : {}
  const lost = Object.keys(server).filter((key) => !CONNECTOR_FIELDS.has(key))
  const notes = lost.length ? [`Comes without ${lost.join(', ')}: KBridge has no such settings`] : []
  if (!server.url) {
    const passed = listOf(server.env_vars).map((one) => isRecord(one) ? one.name : one).map((variable) => [variable, reference(variable)])
    const env = { ...Object.fromEntries(passed), ...objectOf(server.env) }
    return {
      entry: {
        command: server.command, args: listOf(server.args), ...(Object.keys(env).length ? { env } : {}),
        ...(server.cwd ? { workingDirectory: server.cwd } : {}), ...off,
      },
      notes,
    }
  }
  const headers: Json = { ...objectOf(server.http_headers) }
  for (const [header, variable] of Object.entries(objectOf(server.env_http_headers))) headers[header] = reference(variable)
  if (server.bearer_token_env_var) headers.Authorization = `Bearer ${reference(server.bearer_token_env_var)}`
  const signs = Object.keys(headers).length > 0
  const { client_id: clientId, client_secret: clientSecret } = objectOf(server.oauth)
  return {
    entry: { type: 'http', url: server.url, ...(signs ? { headers } : {}), ...off },
    // The sign-ins of Codex are not opened, so whether there is one is not known.
    notes: signs ? notes : ['If it asks for a sign-in, you sign in again', ...notes],
    ...(clientId ? { registration: { serverName: name, serverUrl: server.url, clientId, ...(clientSecret ? { clientSecret } : {}) } } : {}),
  }
}

/** Codex changes files with one tool and names it in a hook also as Claude Code does. */
const TOOLS: Record<string, string> = { apply_patch: 'Edit|Write|NotebookEdit', spawn_agent: 'Agent' }
const matcherOf = (matcher: string): string => {
  const plain = /^[\w|]+$/.test(matcher)
  return matcher.replace(/\b(?:apply_patch|spawn_agent)\b/g, (tool) => plain ? TOOLS[tool]! : `(?:${TOOLS[tool]})`)
}

function handlerOf(handler: Json): Json | null { // null: Codex does nothing with it either
  if (handler.type === 'mcp_tool') return handler
  const command = (windows && textOf(handler.commandWindows ?? handler.command_windows)) || textOf(handler.command)
  if (handler.type !== 'command' || !command) return null
  const { commandWindows: _own, command_windows: _alias, additionalContextLimit: _limit, ...rest } = handler
  // Codex runs it in cmd, which Bridge does not have; bash would lose the backslashes of its paths.
  return windows ? { ...rest, command: command.replace(/%(\w+)%/g, '${env:$1}'), shell: 'powershell' } : { ...rest, command }
}

/** The key of a decision has the path of the file in it, which Windows may write in several ways. */
const sameKey = (key: string): string => windows ? key.replaceAll('\\', '/').toLowerCase() : key
const label = (event: string): string => event.replace(/(?<!^)[A-Z]/g, '_$&').toLowerCase()

export interface CodexHooks {
  hooks: Json
  about: Map<unknown, AboutHook>
  /** Events no engine of Bridge has. */
  unknown: string[]
}

/** The hooks of several files; `states`: what the person decided about each one. */
export function hooksOf(files: Array<{ file: string; hooks: Json }>, states: Json): CodexHooks {
  const all: Json = {}
  const decided = new Map(Object.entries(states).map(([key, state]) => [sameKey(key), objectOf(state)]))
  const about: CodexHooks['about'] = new Map()
  const unknown = new Set<string>()
  for (const { file, hooks } of files) {
    for (const [event, groups] of Object.entries(hooks)) {
      for (const [at, group] of listOf(groups).entries()) {
        if (!isRecord(group)) continue
        for (const [index, one] of listOf(group.hooks).entries()) {
          const handler = isRecord(one) ? handlerOf(one) : null
          if (!handler) continue
          if (!isHookEvent(event)) { unknown.add(event); continue }
          const state = decided.get(sameKey(`${file}:${label(event)}:${at}:${index}`))
          const matcher = textOf(group.matcher)
          about.set(handler, {
            // One that the person never allowed does not run there either.
            off: state?.enabled === false || !state?.trusted_hash,
            notes: [
              ...(matcher?.includes('apply_patch') ? ['It gets Edit, Write and NotebookEdit calls in place of apply_patch, with the fields of these tools'] : []),
              ...(handler.shell ? ['Runs in PowerShell, in Codex it was cmd'] : []),
            ],
          })
          put(all, event, [...listOf(field(all, event)), { ...(matcher ? { matcher: matcherOf(matcher) } : {}), hooks: [handler] }])
        }
      }
    }
  }
  return { hooks: all, about, unknown: [...unknown] }
}

export interface CodexAgent { name: string; description?: string; text: string; notes: string[] }

const AGENT_FIELDS = new Set(['name', 'description', 'developer_instructions', 'model_reasoning_effort', 'nickname_candidates', 'config_file'])
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh'])

/** A role of Codex as the Markdown file of an agent. */
export function agentOf(name: string, role: Json): CodexAgent {
  const description = textOf(role.description)
  const effort = EFFORTS.has(String(role.model_reasoning_effort)) ? { effort: role.model_reasoning_effort } : {}
  const lost = Object.keys(role).filter((key) => !AGENT_FIELDS.has(key))
  const front = stringify({ name, ...(description ? { description } : {}), ...effort }, { lineWidth: 0 })
  return {
    name, description, text: `---\n${front}---\n\n${(textOf(role.developer_instructions) ?? description ?? '').trim()}\n`,
    notes: lost.length ? [`Comes without ${lost.join(', ')}: these are settings of Codex`] : [],
  }
}

/** Every file with a role in it, below a folder. */
export async function roleFiles(folder: string, failed: Failed): Promise<string[]> {
  const entries = await held(fs.promises.readdir(folder, { withFileTypes: true, recursive: true }), folder, failed)
  return entries.filter((entry) => entry.isFile() && entry.name.endsWith('.toml')).map((entry) => path.join(entry.parentPath, entry.name)).sort()
}
