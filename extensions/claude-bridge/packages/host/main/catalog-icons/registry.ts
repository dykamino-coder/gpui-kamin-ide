//! Страница знает только ключ. Разрешение на чтение принадлежит хосту и конкретному соединению.
import { randomUUID } from 'node:crypto'
import type { McpServerState } from '../mcp/transports/context'
import { localImage, localSource, skillSource, type LocalIcon } from './local'
import { digest, serverImage, serverSource, type ServerIcon } from './server'

// Не зависит от наличия логотипа у плагина. Символ сохраняется при копировании
// конфигурации в хосте, но не попадает в JSON сервера и страницы.
export const connectorRoot = Symbol('plugin folder')
const generation = randomUUID()
const locals = new Map<string, LocalIcon>()
const plugins = new Map<string, { base: string; iconKey?: string }>()
const connectors = new Map<string, string>()
const servers = new Map<string, WeakRef<ServerIcon>>()
const connections = new WeakMap<McpServerState, ServerIcon>()
const pending = new Map<string, Promise<string | null>>()

function index<T>(map: Map<string, T>, id: string, value: T) {
  map.delete(id)
  map.set(id, value)
  if (map.size > 8192) map.delete(map.keys().next().value!)
}

export function previewKeys(root: string, names: string[]) {
  const plugin = plugins.get(root)
  if (!plugin) return
  const serverIcons = names.map(name => connectors.get(root + ':' + name))
  return { ...plugin, serverIcons }
}

function remember(source?: LocalIcon | null) {
  if (!source) return
  // Skill folders have no file stat until visible. Each discovery gets a new key.
  const key = 'folder' in source ? randomUUID() : digest(generation + JSON.stringify(source))
  index(locals, key, source)
  return key
}

export async function pluginIcon(root: string, icon: unknown, base = root) {
  if (!root) return
  const declared = typeof icon === 'string' && icon.length <= 512 ? icon : ''
  const local = await localSource(base, root, declared)
  if (local === null) return
  const iconKey = remember(local)
  index(plugins, root, { base, iconKey })
  return iconKey
}

export function skillIcon(file: string, root: string, base = root) {
  return remember(skillSource(base, root, file))
}

export function revokeIcon(state: McpServerState) {
  connections.get(state)?.cancel.abort()
  connections.delete(state)
  const config: typeof state.config & { [connectorRoot]?: string } = state.config
  const slot = config[connectorRoot] + ':' + config.pluginServerName
  if (connectors.get(slot) === state.iconKey) connectors.delete(slot)
  if (state.iconKey) servers.delete(state.iconKey)
  state.iconKey = undefined
}

/** Ответ без icons отзывает старое предложение. До первого ответа доступен только диск. */
export function acceptIcons(state: McpServerState, icons: unknown) {
  revokeIcon(state)
  if (!state.config.enabled || state.expectedDisconnect) return
  connections.set(state, serverSource(state, true, icons))
  serverIcon(state)
}

export function serverIcon(state: McpServerState) {
  if (!state.config.enabled && connections.get(state)?.revision) revokeIcon(state)
  let source = connections.get(state)
  if (!source) {
    source = serverSource(state, false)
    connections.set(state, source)
  }
  const key = state.iconKey ??= 'server:' + randomUUID()
  index(servers, key, new WeakRef(source))
  const config: typeof state.config & { [connectorRoot]?: string } = state.config
  const root = config[connectorRoot]
  if (root && config.pluginServerName) index(connectors, root + ':' + config.pluginServerName, key)
  return key
}

export function catalogIcon(key: string): Promise<string | null> {
  const local = locals.get(key)
  const server = servers.get(key)?.deref()
  if (!local && !server) return Promise.resolve(null)
  const same = pending.get(key)
  if (same) return same
  if (pending.size >= 16) return Promise.resolve(null)
  const read = local ? localImage(local) : serverImage(server!)
  const result = read.then(url => server?.cancel.signal.aborted ? null : url, () => null)
    .finally(() => pending.delete(key))
  pending.set(key, result)
  return result
}
