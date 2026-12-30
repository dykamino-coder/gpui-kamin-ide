//! Состояние установок для одной выдачи. Значения настроек нужны только диалогу.
import { stat } from 'node:fs/promises'
import { knownMarketplaces } from '../marketplace/known-store'
import { installedPluginRows, pluginSwitches } from './installed'
import { mergePluginDeclarations } from './effective-manifest'
import { manifestFiles, pluginManifestObject } from './manifest-file'
import { readMarketplace } from './marketplace-file'
import { dependencyProblem, pluginDependencies, type PluginDependency } from './dependency-requirements'
import { splitPluginId } from './plugin-id'

type Declaration = Record<string, any>

export class PluginCards {
  readonly installed = installedPluginRows()
  readonly known = knownMarketplaces()
  private readonly switches = pluginSwitches()
  private readonly markets = new Map<string, Map<string, Declaration>>()
  private readonly files = new Map<string, ReturnType<typeof manifestFiles>>()
  private readonly declarations = new Map<string, Promise<Declaration>>()
  private readonly available = new Map<string, Promise<boolean>>()

  private cached(id: string) {
    let result = this.available.get(id)
    if (!result) {
      const root = this.installed[id]?.[0]?.installPath
      result = root ? stat(root).then(s => s.isDirectory(), () => false) : Promise.resolve(false)
      this.available.set(id, result)
    }
    return result
  }

  index(marketplace: string, plugins: Declaration[]) {
    this.markets.set(marketplace, new Map(plugins.map(row => [row.name, row])))
  }

  entry(name: string, marketplace: string) {
    if (!marketplace || marketplace === 'local') return null
    if (!this.markets.has(marketplace)) {
      this.index(marketplace, readMarketplace(this.known[marketplace]?.installLocation)?.plugins ?? [])
    }
    return this.markets.get(marketplace)?.get(name) ?? null
  }

  async filesAt(root: string) {
    let found = this.files.get(root)
    if (!found) this.files.set(root, found = manifestFiles(root))
    return found
  }

  manifest(id: string) {
    let result = this.declarations.get(id)
    if (!result) {
      const { name, marketplace } = splitPluginId(id)
      const root = this.installed[id]?.[0]?.installPath ?? ''
      const local = root ? this.filesAt(root).then(files => pluginManifestObject(root, name => files.values.get(name))) : Promise.resolve(undefined)
      result = local.then(own => mergePluginDeclarations(root, name, this.entry(name, marketplace), own ?? null))
      this.declarations.set(id, result)
    }
    return result
  }

  private async enabled(id: string) {
    return this.switches.get(id) ?? ((await this.manifest(id)).defaultEnabled !== false)
  }

  private async dependency(parent: string, dep: PluginDependency) {
    const { id, version } = dep
    const row = this.installed[id]?.[0]
    const installed = await this.cached(id)
    const requested = version ? id + ' ' + version : id
    const issue = dependencyProblem(parent, dep, installed, row?.version)
    return {
      name: splitPluginId(id).name, requested, installed, enabled: installed && await this.enabled(id),
      issue: row && !installed ? 'Reinstall ' + requested + ' to restore missing files.' : row && issue,
    }
  }

  async state(id: string) {
    const installPath = this.installed[id]?.[0]?.installPath
    const isCached = await this.cached(id)
    if (!this.installed[id]) return { isInstalled: false as const, isCached, installPath: undefined }
    const manifest = await this.manifest(id)
    const { marketplace } = splitPluginId(id)
    const requirements = pluginDependencies(manifest, marketplace)
    const schema = manifest.userConfig
    return {
      isInstalled: true as const, isCached, ...(isCached ? { installPath } : {}),
      enabled: await this.enabled(id),
      dependencies: await Promise.all(requirements.map(dep => this.dependency(id, dep))),
      hasOptions: isCached && !!schema && typeof schema === 'object' && Object.keys(schema).length > 0,
    }
  }
}
