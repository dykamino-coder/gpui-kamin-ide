import { readJsonObject } from '../json-settings'
import path from 'path'
import type { GitPlace } from '@kamin/bridge-contracts/extension-item'
import type { PluginCatalog } from './catalog'
import { changePlugins, type PluginRegistry } from './registry'
import { ownedCache } from './cache-paths'
import { findPluginManifest, marketplaceFiles } from './manifest-file'
import { sameTree } from './plugin-files'
import { assertCanEnablePlugins, ensureDependencyClosure, pluginDefaultEnabled } from './dependencies'

/** A change of a plugin when everything is ready and nothing is made yet. */
export interface PluginChange {
  data: PluginRegistry
  key: string
  /** The plugins that it needs. */
  dependencies: readonly string[]
}
/** Looks at the change. One that throws stops it, and nothing is left of it. */
export type PluginCheck = (change: PluginChange) => Promise<void>

export interface PluginInstall {
  source: string
  folders?: string[]
  marketplace: string
  name?: string
  version?: string
  preserveEnabled?: boolean
  /** Refuses when a plugin with this id is installed. */
  refuse?: (id: string) => void
  /** The commit the source is from, when it was downloaded. */
  revision?: string
  /** Where to look for a newer one, for a plugin of no marketplace. */
  repository?: GitPlace
  /** Publishes nothing when the installed copy is what `source` holds. */
  unlessSame?: boolean
  update?: { revision: string; manifest: Record<string, unknown> }
  check?: PluginCheck
  /** The marketplaces as this change sees them; none: as they are. */
  catalog?: PluginCatalog
}

/** Resolve metadata once inside the registry transaction. Only a manual
 * folder selection derives its name from the manifest or directory. */
export function publishPlugin(input: PluginInstall) {
  const { source, marketplace, preserveEnabled, update, refuse, unlessSame } = input
  return changePlugins(async data => {
    const found = update ?? findPluginManifest(source)
    if (!found && !input.folders && marketplaceFiles(source).length) {
      throw new Error('This folder is a marketplace. Use "Add Marketplace" and select a plugin.')
    }
    // Throws for a manifest that is there and cannot be read.
    const manifest = found?.manifest ?? readJsonObject(path.join(source, '.claude-plugin', 'plugin.json'))
    const declared = typeof manifest.name === 'string' ? manifest.name.trim() : ''
    const pluginName = input.name ?? (declared || path.basename(source))
    const version = String(input.version || manifest.version ||
      (marketplace !== 'local' && data.catalog.entry(pluginName, marketplace)?.version) || '1.0.0')
    const key = pluginName + '@' + marketplace
    if (data.plugins[key]) refuse?.(key)
    const previous = data.plugins[key]?.[0]
    if (update && !previous) return null
    const revision = update?.revision ?? input.revision
    // Whether the installed copy is current is decided by its files; a known
    // revision only saves comparing them. The callers know different ones (a
    // refresh the revision of the folder, a click none), so a copy judged by
    // its revision alone was made again by each of them.
    const kept = update ? ownedCache(pluginName, marketplace, previous?.installPath) : unlessSame
    if (kept && previous?.installPath && previous.version === version) {
      if (update && previous.sourceRevision === revision) return null
      if (await sameTree(source, previous.installPath)) {
        if (revision && revision !== previous.sourceRevision) await data.noteRevision(key, revision)
        return null
      }
    }
    const dependencies = await ensureDependencyClosure(data, key, manifest)
    const activate = (preserveEnabled ? data.enabled[key] : undefined)
      ?? pluginDefaultEnabled(data, pluginName, marketplace, manifest)
    if (activate) await assertCanEnablePlugins(data, [...dependencies, key])
    const cacheDir = await data.stage(pluginName, marketplace, version, source, { revision, repository: input.repository, folders: input.folders })
    await input.check?.({ data, key, dependencies })
    await data.commit({ dependencies, key, enabled: preserveEnabled ? undefined : activate, activate })
    return { data, dependencies, cacheDir, key, pluginName, version }
  }, input.catalog)
}

export type PluginPublication = NonNullable<Awaited<ReturnType<typeof publishPlugin>>>
