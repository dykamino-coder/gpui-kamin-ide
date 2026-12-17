import { readJsonObject } from '@kamin/bridge-host/main/json-settings'
import fs from 'fs'
import path from 'path'
import semver from 'semver'
import { assertUniqueEnabledPluginNames, listEnabledInstalledPlugins, readPluginManifest } from '@kamin/bridge-host/main/plugin-helpers'
import { resolvePluginSource } from '@kamin/bridge-host/main/plugins/source'
import type { PluginRegistry } from '@kamin/bridge-host/main/plugins/registry'

interface PluginDependency { id: string; version?: string }

function pluginDependencies(manifest: any, marketplace: string): PluginDependency[] {
  if (!Array.isArray(manifest?.dependencies)) return []
  const out: PluginDependency[] = []
  const seen = new Set<string>()
  for (const raw of manifest.dependencies) {
    let name = ''
    let declaredMarketplace = ''
    let version: string | undefined
    if (typeof raw === 'string') name = raw
    else if (raw && typeof raw === 'object') {
      if (typeof raw.name === 'string') name = raw.name
      if (typeof raw.marketplace === 'string') declaredMarketplace = raw.marketplace
      if (typeof raw.version === 'string' && raw.version.trim()) version = raw.version.trim()
    }
    if (!name) continue
    const id = name.includes('@') ? name : `${name}@${declaredMarketplace || marketplace}`
    const key = JSON.stringify([id, version])
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ id, version })
  }
  return out
}

function mergeMarketplaceDependencies(data: PluginRegistry, pluginName: string, marketplace: string, manifest: any): any {
  const marketplaceEntry = data.catalog.entry(pluginName, marketplace) ?? {}
  const dependencies = [
    ...(Array.isArray(marketplaceEntry.dependencies) ? marketplaceEntry.dependencies : []),
    ...(Array.isArray(manifest?.dependencies) ? manifest.dependencies : []),
  ]
  return dependencies.length > 0 ? { ...manifest, dependencies } : manifest
}

export function pluginDefaultEnabled(data: PluginRegistry, pluginName: string, marketplace: string, manifest: any): boolean {
  const marketplaceEntry = data.catalog.entry(pluginName, marketplace) ?? {}
  if (typeof marketplaceEntry.defaultEnabled === 'boolean') return marketplaceEntry.defaultEnabled
  return typeof manifest?.defaultEnabled === 'boolean' ? manifest.defaultEnabled : true
}

function installedManifest(data: PluginRegistry, pluginId: string): any {
  const root = data?.plugins?.[pluginId]?.[0]?.installPath
  if (typeof root !== 'string') return null
  try { return readJsonObject(path.join(root, '.claude-plugin', 'plugin.json')) } catch { return {} }
}

export function resolveDependencyClosure(data: PluginRegistry, pluginId: string, manifestOverride?: any): string[] {
  const result = new Set<string>()
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const visit = (id: string, manifest?: any): void => {
    if (visited.has(id)) return
    if (visiting.has(id)) throw new Error(`Plugin dependency cycle detected at ${id}`)
    visiting.add(id)
    const marketplace = id.includes('@') ? id.slice(id.lastIndexOf('@') + 1) : ''
    const pluginName = id.includes('@') ? id.slice(0, id.lastIndexOf('@')) : id
    const effectiveManifest = mergeMarketplaceDependencies(data, pluginName, marketplace, manifest ?? installedManifest(data, id))
    for (const dependency of pluginDependencies(effectiveManifest, marketplace)) {
      const depId = dependency.id
      if (!data?.plugins?.[depId]?.[0]?.installPath) {
        throw new Error(`Missing dependency ${depId} required by ${id}. Install it first.`)
      }
      if (dependency.version) {
        const installedVersion = String(data.plugins[depId][0].version ?? '')
        if (!semver.validRange(dependency.version)) throw new Error(`Invalid dependency range ${dependency.version} for ${depId}`)
        if (!semver.valid(installedVersion) || !semver.satisfies(installedVersion, dependency.version, { includePrerelease: true })) {
          throw new Error(`Dependency ${depId}@${installedVersion || 'unknown'} does not satisfy ${dependency.version} required by ${id}`)
        }
      }
      visit(depId)
      result.add(depId)
    }
    visiting.delete(id)
    visited.add(id)
  }
  visit(pluginId, manifestOverride)
  return [...result]
}

/** Install missing dependency plugins from configured marketplaces, validate
 * version ranges/cycles, and return dependencies in enable order. */
export async function ensureDependencyClosure(data: PluginRegistry, pluginId: string, manifestOverride?: any): Promise<string[]> {
  const result = new Set<string>()
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const rootAt = pluginId.lastIndexOf('@')
  const rootMarketplace = rootAt > 0 ? pluginId.slice(rootAt + 1) : ''

  const visit = async (id: string, manifest?: any): Promise<void> => {
    if (visited.has(id)) return
    if (visiting.has(id)) throw new Error(`Plugin dependency cycle detected at ${id}`)
    visiting.add(id)
    const at = id.lastIndexOf('@')
    const pluginName = at > 0 ? id.slice(0, at) : id
    const marketplace = at > 0 ? id.slice(at + 1) : ''
    const effectiveManifest = mergeMarketplaceDependencies(data, pluginName, marketplace, manifest ?? installedManifest(data, id))

    for (const dependency of pluginDependencies(effectiveManifest, marketplace)) {
      const depId = dependency.id
      const depAt = depId.lastIndexOf('@')
      const depName = depAt > 0 ? depId.slice(0, depAt) : depId
      const depMarketplace = depAt > 0 ? depId.slice(depAt + 1) : marketplace
      let installed = data?.plugins?.[depId]?.[0]

      if (!installed?.installPath) {
        if (!data.catalog.allows(rootMarketplace, depMarketplace)) {
          throw new Error(
            `Cross-marketplace dependency ${depId} required by ${id} is not allowed; `
            + `add ${depMarketplace} to allowCrossMarketplaceDependenciesOn in ${rootMarketplace}`,
          )
        }
        const marketplaceRoot = data.catalog.root(depMarketplace)
        if (!marketplaceRoot) {
          throw new Error(`Missing dependency ${depId} required by ${id}; marketplace is not configured`)
        }
        const catalogEntry = data.catalog.entry(depName, depMarketplace)
        if (!catalogEntry?.name) {
          throw new Error(`Missing dependency ${depId} required by ${id}; plugin is not in the configured marketplace`)
        }
        const source = await resolvePluginSource(catalogEntry, depMarketplace, marketplaceRoot)
        if (!source.dir || !fs.existsSync(source.dir)) {
          throw new Error(`Unable to resolve dependency ${depId}: ${source.error || 'source directory not found'}`)
        }
        const localManifest = await readPluginManifest(source.dir) ?? {}
        const version = String(localManifest.version ?? catalogEntry.version ?? '1.0.0')
        if (dependency.version) {
          if (!semver.validRange(dependency.version)) throw new Error(`Invalid dependency range ${dependency.version} for ${depId}`)
          if (!semver.valid(version) || !semver.satisfies(version, dependency.version, { includePrerelease: true })) {
            throw new Error(`Dependency ${depId}@${version} does not satisfy ${dependency.version} required by ${id}`)
          }
        }
        await data.stage(depName, depMarketplace, version, source.dir)
        installed = data.plugins[depId]![0]
      }

      if (dependency.version) {
        const installedVersion = String(installed.version ?? '')
        if (!semver.validRange(dependency.version)) throw new Error(`Invalid dependency range ${dependency.version} for ${depId}`)
        if (!semver.valid(installedVersion) || !semver.satisfies(installedVersion, dependency.version, { includePrerelease: true })) {
          throw new Error(`Dependency ${depId}@${installedVersion || 'unknown'} does not satisfy ${dependency.version} required by ${id}`)
        }
      }

      await visit(depId)
      result.add(depId)
    }
    visiting.delete(id)
    visited.add(id)
  }

  await visit(pluginId, manifestOverride)
  return [...result]
}

// Traverse incoming edges once. A missing sibling or cycle must not
// accidentally make an in-use plugin removable.
export function enabledDependants(data: PluginRegistry, targetId: string): string[] {
  const enabled = data.enabled
  const parents = new Map<string, Set<string>>()
  const active = new Set<string>()
  for (const id of Object.keys(data.plugins)) {
    if (id === targetId) continue
    const at = id.lastIndexOf('@')
    const name = at > 0 ? id.slice(0, at) : id
    const market = at > 0 ? id.slice(at + 1) : ''
    const manifest = installedManifest(data, id)
    if (!manifest) continue
    if (enabled[id] ?? pluginDefaultEnabled(data, name, market, manifest)) active.add(id)
    const effective = mergeMarketplaceDependencies(data, name, market, manifest)
    for (const dep of pluginDependencies(effective, market)) {
      let incoming = parents.get(dep.id)
      if (!incoming) parents.set(dep.id, incoming = new Set())
      incoming.add(id)
    }
  }
  const seen = new Set([targetId])
  for (const id of seen) {
    for (const parent of parents.get(id) ?? []) seen.add(parent)
  }
  return [...active].filter(id => seen.has(id))
}

export async function assertCanEnablePlugins(data: PluginRegistry, pluginIds: readonly string[]): Promise<void> {
  if (pluginIds.length === 0) return
  const activeIds = (await listEnabledInstalledPlugins(undefined, data.catalog)).map(plugin => plugin.key)
  assertUniqueEnabledPluginNames([...activeIds, ...pluginIds])
}
