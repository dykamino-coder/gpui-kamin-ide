import { collectPluginHooks } from '../../plugins/hook-declarations'
import { safeResolve } from '../../sync/plugin-files'
import { pluginFileReader, pluginManifestObject } from '../../plugins/manifest-file'

type Fields = Record<string, unknown>

function fields(value: unknown): Fields | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : undefined
}

/** What a plugin declares, as it runs. No cache survives an install or an edit. */
export function pluginMetadata(dir: string) {
  const read = pluginFileReader(dir)
  const own = pluginManifestObject(dir, read)
  const manifest = own ?? fields(read('plugin.json'))
  const servers = new Set<string>()
  const declared = manifest?.mcpServers
  for (const item of ['.mcp.json', ...(Array.isArray(declared) ? declared : [declared])]) {
    const list = fields(typeof item === 'string' ? safeResolve(dir, item) && read(item.replace(/^\.\//, '')) : item)
    for (const name of Object.keys(fields(list?.mcpServers) ?? list ?? {})) servers.add(name)
  }
  return { manifest, servers: [...servers], hooks: collectPluginHooks(dir, manifest ?? {}, read), primary: own }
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
