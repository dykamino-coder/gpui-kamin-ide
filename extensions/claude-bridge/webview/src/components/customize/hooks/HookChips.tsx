// Atomic chip primitives + the host-resolution helper used across the Hooks
// tab (active hook detail, library card, log row).

import { DetailTag } from '../shared/DetailTag'
import type { JSX } from 'preact'

interface HookHandlerLike {
  type: string
  host?: string
}

export function EventChip({ event }: { event: string }): JSX.Element {
  return <DetailTag>{event}</DetailTag>
}

export function TypeChip({ type }: { type: string }): JSX.Element {
  const icons: Record<string, string> = { command: 'fa-terminal', prompt: 'fa-wand-magic-sparkles', agent: 'fa-robot', http: 'fa-globe', mcp_tool: 'fa-plug' }
  return <DetailTag icon={icons[type] ?? 'fa-cog'}>{type}</DetailTag>
}

export function HostChip({ host }: { host: 'local' | 'server' | 'http' | 'auto' }): JSX.Element {
  const conf: Record<string, { icon: string; label: string; tooltip: string }> = {
    local: { icon: 'fa-bolt', label: 'Local', tooltip: 'Runs on your local machine via the VSIX bridge host — has access to files, git, npm, IDE' },
    server: { icon: 'fa-server', label: 'Server', tooltip: 'Runs inside the bridge container — limited to JSON transformations and HTTP calls' },
    http: { icon: 'fa-globe', label: 'HTTP', tooltip: 'POSTs to external URL' },
    auto: { icon: 'fa-shuffle', label: 'Auto', tooltip: 'Bridge picks default based on event/matcher' },
  }
  const c = conf[host] ?? conf.auto!
  return <DetailTag icon={c.icon} tooltip={c.tooltip}>{c.label}</DetailTag>
}

export function SourceChip({ source }: { source: { kind: string; pluginId?: string; projectPath?: string } }): JSX.Element {
  const map: Record<string, { icon: string; label: string }> = {
    user: { icon: 'fa-user', label: 'User' },
    project: { icon: 'fa-folder-tree', label: 'Project' },
    plugin: { icon: 'fa-puzzle-piece', label: 'Plugin' },
    library: { icon: 'fa-box-archive', label: 'Library' },
    bridge: { icon: 'fa-bridge', label: 'Bridge' },
  }
  const c = map[source.kind] ?? map.user!
  const tooltip = source.pluginId ? `${c.label}: ${source.pluginId}` : source.projectPath ? `${c.label}: ${source.projectPath}` : c.label
  return <DetailTag icon={c.icon} tooltip={tooltip}>{c.label}</DetailTag>
}

export function CategoryChip({ category }: { category: string }): JSX.Element {
  return <DetailTag>{category}</DetailTag>
}

/** Resolve which host badge to display next to a hook in the Active / Library
 *  panes. Honours an explicit `host` field, otherwise falls back to type-based
 *  defaults (prompt/agent → server, http → http, command → auto). */
export function resolveDisplayHost(h: HookHandlerLike): 'local' | 'server' | 'http' | 'auto' {
  if (h.host === 'local' || h.host === 'server' || h.host === 'http') return h.host
  if (h.type === 'prompt' || h.type === 'agent') return 'server'
  if (h.type === 'http') return 'http'
  // Default: most events default to local for command type. Show 'auto' if no override.
  return 'auto'
}
