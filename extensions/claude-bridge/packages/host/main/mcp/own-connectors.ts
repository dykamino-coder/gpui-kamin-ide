// The person's own connectors, in Bridge's `mcp.json`. A person may edit the
// file and an entry may come from another program, so a save changes in one
// entry only what was changed: the fields Bridge does not know stay, and so
// does a `${VAR}` reference whose value is what Bridge holds in memory.
import type { ExternalMcpServerConfig } from '../../shared/types'
import { isDeepStrictEqual } from 'node:util'
import { changeOwn } from '../own-files'
import { resolveEnvVars } from './discovery'
import { getMcpStore } from './state-persistence'
import { isRecord } from '@kamin/bridge-contracts/is-record'

type Entry = Record<string, unknown>
type Servers = Record<string, unknown>
/** The fields of an entry that Bridge reads and writes. */
const OWNED = ['type', 'url', 'headers', 'command', 'args', 'env', 'oauth'] as const

const isEntry = (value: unknown): value is Entry =>
  isRecord(value)

/** The connector type an entry's `type` means; anything unknown is stdio. */
function entryType(type: unknown): ExternalMcpServerConfig['type'] {
  return type === 'sse' || type === 'http' || type === 'ws' ? type : 'stdio'
}

/** A new entry for a connector. Unset fields are left out. */
function entryOf(config: Omit<ExternalMcpServerConfig, 'id'>): Entry {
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
export function mergeEntry(written: unknown, config: ExternalMcpServerConfig): Entry {
  const next = entryOf(config)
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

/** Changes the connectors in `mcp.json`; the rest of it stays. Read, change and
 *  write are one step, so another window cannot write in between. Throws when
 *  the change did not reach the disk. */
function changeConnectors(change: (servers: Servers) => void) {
  return changeOwn('connectors', own => {
    const previous = own.mcpServers ?? {}
    if (!isEntry(previous)) throw new Error('Expected an object for mcpServers in mcp.json')
    const servers = { ...previous }
    change(servers)
    if (isDeepStrictEqual(servers, previous)) return false
    own.mcpServers = servers
    return true
  })
}

/** `__proto__` is a possible name: define, never assign. */
const put = (servers: Servers, name: string, value: Entry): void => {
  Object.defineProperty(servers, name, { value, enumerable: true, configurable: true, writable: true })
}

/** Of a plugin or a project: its file is not ours to write. */
export const isOwnConnector = ({ sourceType }: Pick<ExternalMcpServerConfig, 'sourceType'>): boolean => !sourceType || sourceType === 'user'

/** Without `create` a connector that another window has removed stays removed. */
export async function saveConnector(config: ExternalMcpServerConfig, options: { create: boolean; oldName?: string }) {
  if (!isOwnConnector(config)) return
  config = structuredClone(config)
  await changeConnectors((servers) => {
    const oldName = options.oldName ?? config.name
    const written = Object.hasOwn(servers, oldName) ? servers[oldName] : undefined
    if (written === undefined && !options.create) return
    if (oldName !== config.name) delete servers[oldName]
    put(servers, config.name, mergeEntry(written, config))
  })
}

/** `refuse` throws when the names that are there forbid the new one. */
export function addConnector(config: Omit<ExternalMcpServerConfig, 'id'>, refuse: (names: string[]) => void) {
  config = structuredClone(config)
  return changeConnectors((servers) => {
    refuse(Object.keys(servers))
    put(servers, config.name, entryOf(config))
  })
}

export const removeConnector = (name: string) => changeConnectors((servers) => { delete servers[name] })

/** Connectors added by hand once lived in another store of Bridge. */
export function migrateLegacyConnectors() {
  const store = getMcpStore()
  const legacy = (store.get('mcpServers') ?? []).filter((config) => !config.autoDiscovered)
  if (!legacy.length) return
  return changeConnectors((servers) => {
    for (const config of legacy) if (!Object.hasOwn(servers, config.name)) put(servers, config.name, entryOf(config))
  }).then(() => store.set('mcpServers', [])).catch(error => {
    console.error('[MCP] The connectors of an older version stay in their store:', error)
  })
}
