// The files of a listed plugin, as its marketplace declares them.
import path from 'path'
import fs from 'fs'
import { PluginCatalog } from './catalog'
import { pluginSource, presentPluginDir, resolvePluginSource } from './source'

export interface PluginFiles { source: string; revision?: string }

export async function declaredFiles(
  name: string, marketplace: string, { download = true, catalog = new PluginCatalog() }: { download?: boolean; catalog?: PluginCatalog } = {},
): Promise<PluginFiles> {
  const root = catalog.root(marketplace)
  if (!root) throw new Error('Marketplace not found')
  const entry = catalog.listed(name, marketplace)
  // A failed declared source must never fall back to copying a different
  // folder over the last working plugin.
  if (entry?.source) {
    const present = download ? null : presentPluginDir(entry, marketplace, root)
    if (present) return { source: present }
    const result = await resolvePluginSource(entry, marketplace, root)
    if (!result.dir) throw new Error(result.error ?? 'Plugin source unavailable')
    return { source: result.dir, revision: result.revision }
  }
  const child = path.join(root, name)
  return { source: fs.existsSync(child) ? child : root }
}

/** What an install copies. A page names the folder it shows; a plugin that is
 *  not in the marketplace's own files is taken at the commit declared now. */
export async function filesToInstall(name: string, marketplace: string, shownPath: string): Promise<PluginFiles> {
  const catalog = new PluginCatalog()
  const root = catalog.root(marketplace)
  const entry = root ? catalog.listed(name, marketplace) : undefined
  if (root && entry && pluginSource(entry, root).kind !== 'local') return declaredFiles(name, marketplace)
  if (!shownPath) throw new Error('Plugin files not found')
  return { source: shownPath }
}
