// The user's connectors in `~/.claude.json`. Claude Code CLI writes the same
// file, so a save changes one entry and in it only what the user changed: the
// fields Bridge does not know stay, and so does a `${VAR}` reference whose
// value is what Bridge holds in memory.
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { ExternalMcpServerConfig } from '../../shared/types'
import { writeFileDurably } from '../durable-file'
import { resolveEnvVars } from './discovery'

type Entry = Record<string, unknown>
type Servers = Record<string, unknown>
/** The fields of an entry that Bridge reads and writes. */
const OWNED = ['type', 'url', 'headers', 'command', 'args', 'env', 'oauth'] as const

const isEntry = (value: unknown): value is Entry =>
  !!value && typeof value === 'object' && !Array.isArray(value)

export const claudeJsonPath = (): string => path.join(os.homedir(), '.claude.json')

/** The connector type an entry's `type` means; anything unknown is stdio. */
export function entryType(type: unknown): ExternalMcpServerConfig['type'] {
  return type === 'sse' || type === 'http' || type === 'ws' ? type : 'stdio'
}

/** A new entry for a connector. Unset fields are left out. */
export function configToClaudeJsonEntry(config: ExternalMcpServerConfig): Entry {
  const entry: Entry = { type: config.type }
  if (config.type === 'http' || config.type === 'sse' || config.type === 'ws') {
    if (config.url) entry.url = config.url
    if (config.headers && Object.keys(config.headers).length > 0) entry.headers = config.headers
  } else {
    if (config.command) entry.command = config.command
    if (config.args && config.args.length > 0) entry.args = config.args
    if (config.env && Object.keys(config.env).length > 0) entry.env = config.env
  }
  if (config.oauth) entry.oauth = config.oauth
  return entry
}

/** `next`, written the way the file already writes it where the meaning is the same. */
function keepWritten(written: unknown, next: unknown): unknown {
  if (typeof written === 'string' && typeof next === 'string') return resolveEnvVars(written) === next ? written : next
  if (Array.isArray(written) && Array.isArray(next)) return next.map((value, i) => keepWritten(written[i], value))
  if (isEntry(written) && isEntry(next))
    return Object.fromEntries(Object.entries(next).map(([key, value]) => [key, keepWritten(written[key], value)]))
  return next
}

/** The entry after a change made in Bridge. */
export function mergeClaudeJsonEntry(written: unknown, config: ExternalMcpServerConfig): Entry {
  const next = configToClaudeJsonEntry(config)
  if (!isEntry(written)) return next
  const merged = { ...written }
  for (const field of OWNED) {
    if (next[field] !== undefined) merged[field] = keepWritten(written[field], next[field])
    else delete merged[field]
  }
  if (entryType(written.type) === config.type) {
    if (written.type === undefined) delete merged.type
    else merged.type = written.type
  }
  if (isEntry(written.oauth) && config.type !== 'stdio') {
    // Bridge can use only a sign-in with a server address and a client id.
    const known = typeof written.oauth.authServerUrl === 'string' && typeof written.oauth.clientId === 'string'
    if (isEntry(merged.oauth)) merged.oauth = { ...written.oauth, ...merged.oauth }
    else if (!known) merged.oauth = written.oauth
  }
  return merged
}

/** Changes the `mcpServers` part of `~/.claude.json`; the rest stays as it is.
 *  Read, change and replacement are one synchronous step, so the CLI cannot
 *  write in between, and a failure leaves the previous file. */
export async function mutateClaudeJson(mutate: (mcpServers: Servers) => void): Promise<void> {
  const file = claudeJsonPath()
  let raw: string | undefined
  let parsed: unknown = {}
  try {
    raw = fs.readFileSync(file, 'utf-8')
    parsed = JSON.parse(raw)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Cannot safely read ~/.claude.json')
  }
  if (!isEntry(parsed)) throw new Error('Invalid ~/.claude.json')
  const servers = parsed.mcpServers ?? {}
  if (!isEntry(servers)) throw new Error('Invalid mcpServers in ~/.claude.json')
  const before = JSON.stringify(servers)
  mutate(servers)
  if (raw !== undefined && JSON.stringify(servers) === before) return
  parsed.mcpServers = servers
  // A symlinked file (dotfiles) keeps its link: replace what it points at.
  writeFileDurably(raw === undefined ? file : fs.realpathSync(file), JSON.stringify(parsed, null, 2))
}

/** One connector's own entry. Never brings back one the CLI has removed. */
export const saveEntry = (config: ExternalMcpServerConfig, options: { create: boolean; oldName?: string }): Promise<void> =>
  mutateClaudeJson((servers) => {
    const oldName = options.oldName ?? config.name
    const written = Object.hasOwn(servers, oldName) ? servers[oldName] : undefined
    if (written === undefined && !options.create) return
    if (oldName !== config.name) delete servers[oldName]
    // `__proto__` is a possible name: define, never assign.
    Object.defineProperty(servers, config.name, {
      value: mergeClaudeJsonEntry(written, config), enumerable: true, configurable: true, writable: true,
    })
  })

export const removeEntry = (name: string): Promise<void> => mutateClaudeJson((servers) => { delete servers[name] })