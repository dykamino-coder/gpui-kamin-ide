import { findPluginManifest, pluginFileReader } from '../../plugins/manifest-file'

type Fields = Record<string, unknown>

function fields(value: unknown): Fields | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : undefined
}

/** Resolve optional declarations once per scan. No cache survives an install or an edit. */
export function pluginMetadata(dir: string) {
  const file = pluginFileReader(dir)
  const read = (relative: string) => fields(file(relative))
  const found = findPluginManifest(dir, file)
  const primary = found && !found.error ? found.manifest : undefined
  const manifest = primary ?? read('plugin.json')
  let servers = Object.keys(fields(manifest?.mcpServers) ?? {})
  if (!servers.length) servers = Object.keys(fields(read('.mcp.json')?.mcpServers) ?? {})
  let hooks = fields(manifest?.hooks)
  if (!hooks || !Object.keys(hooks).length) {
    for (const name of [...(primary ? ['plugin.json'] : []), 'hooks.json', '.claude-plugin/hooks.json', 'hooks/hooks.json']) {
      hooks = fields(read(name)?.hooks)
      if (hooks && Object.keys(hooks).length) break
    }
  }
  return { manifest, servers, hooks, primary }
}

export function* hookGroups(hooks: Fields | undefined) {
  for (const [event, groups] of Object.entries(hooks ?? {})) {
    if (!Array.isArray(groups)) continue
    for (const group of groups) {
      if (!Array.isArray(group?.hooks)) continue
      const matcher = typeof group.matcher === 'string' ? group.matcher : undefined
      yield { event, matcher, handlers: group.hooks as unknown[] }
    }
  }
}

export function hookSummary(handler: unknown) {
  const h = fields(handler)
  const type = typeof h?.type === 'string' ? h.type : 'command'
  const value = type === 'command' ? h?.command : type === 'prompt' ? h?.prompt : type === 'http' ? h?.url : undefined
  return { type, summary: typeof value === 'string' ? value.slice(0, 200) : '' }
}
