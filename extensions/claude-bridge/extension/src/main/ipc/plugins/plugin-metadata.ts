import fs from 'node:fs'
import path from 'node:path'

type Fields = Record<string, unknown>

function fields(value: unknown): Fields | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : undefined
}

function read(file: string): Fields | undefined {
  if (!fs.existsSync(file)) return
  try {
    return fields(JSON.parse(fs.readFileSync(file, 'utf8')))
  } catch {
    return
  }
}

/** Resolve optional declarations once per scan. No cache survives an install or an edit. */
export function pluginMetadata(dir: string) {
  const primary = read(path.join(dir, '.claude-plugin', 'plugin.json'))
  const manifest = primary ?? read(path.join(dir, 'plugin.json'))
  let servers = Object.keys(fields(manifest?.mcpServers) ?? {})
  if (!servers.length) servers = Object.keys(fields(read(path.join(dir, '.mcp.json'))?.mcpServers) ?? {})
  let hooks = fields(manifest?.hooks)
  if (!hooks || !Object.keys(hooks).length) {
    for (const name of [...(primary ? ['plugin.json'] : []), 'hooks.json', '.claude-plugin/hooks.json', 'hooks/hooks.json']) {
      hooks = fields(read(path.join(dir, name))?.hooks)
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
