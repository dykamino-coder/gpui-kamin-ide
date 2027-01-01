import { collectPluginHooks } from '../../plugins/hook-declarations'
import { safeResolve } from '../../sync/plugin-files'
import path from 'node:path'
import { readPluginJsonAsync } from '../../plugins/json-file'
import { manifestFiles, pluginManifestObject, type ManifestFiles } from '../../plugins/manifest-file'
import { isRecord } from '@kamin/bridge-contracts/is-record'

type Fields = Record<string, unknown>

function fields(value: unknown): Fields | undefined {
  return isRecord(value) ? value as Fields : undefined
}

/** What a plugin declares, as it runs. No cache survives an install or an edit. */
// Сначала собираем имена из манифестов, затем читаем названные файлы вне потока хоста.
export async function pluginMetadata(dir: string, manifests?: ManifestFiles) {
  const source = manifests ?? await manifestFiles(dir)
  const files = new Map(source.values)
  const missing = new Set<string>()
  const result = declarations(dir, name => {
    if (!files.has(name) && source.possible(name)) missing.add(name)
    return files.get(name)
  })
  if (!missing.size) return result
  await Promise.all([...missing].map(async name => {
    files.set(name, await readPluginJsonAsync(path.join(dir, name)))
  }))
  return declarations(dir, name => files.get(name))
}

function declarations(dir: string, read: (name: string) => unknown) {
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
