// The plugins of an upload as folders the CLIs can read.
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { debugLog } from '../logging'
import type { SyncUserData } from '@kamin/bridge-contracts/sync-types'
import { writePluginModuleTree } from './plugin-modules'
import { writeFileMap } from './write-file-map'

function safePluginDirName(pluginId: string): string {
  const slug = pluginId.replace(/[^a-zA-Z0-9_.-]/g, '-') || 'plugin'
  return `${slug}-${crypto.createHash('sha256').update(pluginId).digest('hex').slice(0, 8)}`
}

/** Namespaced proxy roots and hook metadata. Executables are not materialised
 *  here; the host-side harness owns their processes. */
export async function writePluginSnapshots(userDir: string, plugins: SyncUserData['plugins']): Promise<void> {
  const pluginsDir = path.join(userDir, 'plugins')
  await fsp.rm(pluginsDir, { recursive: true, force: true })
  await fsp.mkdir(pluginsDir, { recursive: true })

  const index: Array<{ id: string; dirName: string; sourceRoot: string; hooks: Record<string, unknown> }> = []
  for (const [pluginId, plugin] of Object.entries(plugins ?? {})) {
    if (!plugin || plugin.id !== pluginId || typeof plugin.name !== 'string') continue
    const dirName = safePluginDirName(pluginId)
    const root = path.join(pluginsDir, dirName)
    await fsp.mkdir(path.join(root, '.claude-plugin'), { recursive: true })
    await fsp.writeFile(
      path.join(root, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ ...plugin.manifest, name: plugin.name }, null, 2),
      'utf-8',
    )
    const modules = await writePluginModuleTree(root, plugin)
    if (modules.length > 0) debugLog('[sync] Plugin hooks modules synced', { plugin: pluginId, modules })
    await writeFileMap(path.join(root, 'skills'), plugin.skills ?? {})
    await writeFileMap(path.join(root, 'rules'), plugin.rules ?? {})
    await writeFileMap(path.join(root, 'agents'), plugin.agents ?? {})
    await writeFileMap(path.join(root, 'commands'), plugin.commands ?? {})
    await fsp.writeFile(
      path.join(root, '.bridge-component-sources.json'),
      JSON.stringify(plugin.componentSources ?? {}),
      'utf-8',
    )
    await writeFileMap(path.join(root, 'workflows'), plugin.workflows ?? {})
    await writeFileMap(path.join(root, 'output-styles'), plugin.outputStyles ?? {})
    await writeFileMap(path.join(root, 'themes'), plugin.themes ?? {})
    if (plugin.settings) await fsp.writeFile(path.join(root, 'settings.json'), plugin.settings, 'utf-8')
    index.push({ id: pluginId, dirName, sourceRoot: plugin.sourceRoot, hooks: plugin.hooks ?? {} })
  }
  await fsp.writeFile(path.join(userDir, 'plugins.json'), JSON.stringify(index, null, 2), 'utf-8')
}
