// How the plugins of a chat's folder differ from the common ones. A plugin can
// be installed for one project only, in another version there, or be switched
// off in the project's settings (listEnabledInstalledPlugins).
import path from 'node:path'
import type { ExternalMcpServerConfig } from '../../shared/types'
import { listEnabledInstalledPlugins } from '../plugins/enabled'
import { discoverPluginConfigs } from './discovery'
import { discoverProjectScopes, type ProjectScopes } from './project-scope'

/** The common connectors a folder does not see: ids of their plugins. */
export type HiddenPlugins = Map<string, Set<string>>

export const pluginOf = (config: ExternalMcpServerConfig): string => `${config.pluginName}@${config.marketplace}`

/** Every connector of the folders' own, with those of their plugins. */
export async function discoverFolders(folders: Iterable<string>): Promise<{ scopes: ProjectScopes; hidden: HiddenPlugins }> {
  const hidden: HiddenPlugins = new Map()
  const scopes = await discoverProjectScopes(folders)
  if (!scopes.size) return { scopes, hidden }
  const common = await listEnabledInstalledPlugins({})
  const same = (plugins: typeof common) => {
    const known = new Set(plugins.map(plugin => JSON.stringify([plugin.key, path.resolve(plugin.installPath)])))
    return (plugin: (typeof common)[number]) => known.has(JSON.stringify([plugin.key, path.resolve(plugin.installPath)]))
  }
  await Promise.all([...scopes].map(async ([folder, configs]) => {
    const plugins = await listEnabledInstalledPlugins({ cwd: folder })
    const [here, everywhere] = [same(plugins), same(common)]
    const gone = common.filter(plugin => !here(plugin))
    if (gone.length) hidden.set(folder, new Set(gone.map(plugin => plugin.key)))
    const own = plugins.filter(plugin => !everywhere(plugin))
    if (own.length) configs.push(...(await discoverPluginConfigs(own)).map(config => ({ ...config, projectRoot: folder })))
  }))
  return { scopes, hidden }
}
