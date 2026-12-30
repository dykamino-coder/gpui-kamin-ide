// Lists carry opaque references only. A renderer cannot choose a path or URL.
import path from 'node:path'
import type { ExternalMcpServerConfig } from '@kamin/bridge-contracts/mcp-types'
import { localImage, type LocalIcon } from './local'
import { connectorId, digest, offeredIcon, serverImage, type ServerIcon } from './server'

type Source = LocalIcon | ServerIcon
const sources = new Map<string, Source>()
const pluginKeys = new Map<string, string>()
const connectors = new Map<string, string>()
function index(map: Map<string, string>, id: string, key: string) {
  map.delete(id)
  map.set(id, key)
  if (map.size > 8192) map.delete(map.keys().next().value!)
}

export function previewKeys(root: string, servers: string[]) {
  const iconKey = pluginKeys.get(root)
  if (!iconKey || !sources.has(iconKey)) return
  const serverIcons = servers.map(name => connectors.get(iconKey + ':' + name))
  return { iconKey, serverIcons }
}

const pending = new Map<string, Promise<string | null>>()
let bytes = 0

function remember(source: Source): string {
  const key = digest(JSON.stringify(source))
  const prev = sources.get(key)
  if (prev) sources.delete(key)
  else if ('src' in source) bytes += source.src?.length ?? 0
  sources.set(key, source)
  while (sources.size > 16384 || bytes > 24 * 1024 * 1024) {
    const first = sources.keys().next().value!
    const old = sources.get(first)!
    if ('src' in old) bytes -= old.src?.length ?? 0
    sources.delete(first)
  }
  return key
}

export function pluginIcon(root: string, icon: unknown): string | undefined {
  if (!root) return
  const key = remember({ root, folder: root, declared: typeof icon === 'string' && icon.length <= 512 ? icon : '' })
  index(pluginKeys, root, key)
  return key
}

export function skillIcon(file: string, root?: string): string {
  const folder = path.dirname(file)
  return remember({ root: root ?? folder, folder })
}

export function serverIcon(config: ExternalMcpServerConfig, icons?: unknown): string {
  const key = remember(offeredIcon(config, icons) ?? { id: connectorId(config) })
  if (config.pluginIconKey && config.pluginServerName) index(connectors, config.pluginIconKey + ':' + config.pluginServerName, key)
  return key
}

export function catalogIcon(key: string): Promise<string | null> {
  const source = sources.get(key)
  if (!source) return Promise.resolve(null)
  const same = pending.get(key)
  if (same) return same
  if (pending.size >= 32) return Promise.resolve(null)
  const read = 'root' in source ? localImage(source) : serverImage(source)
  const result = read.catch(() => null).finally(() => pending.delete(key))
  pending.set(key, result)
  return result
}
