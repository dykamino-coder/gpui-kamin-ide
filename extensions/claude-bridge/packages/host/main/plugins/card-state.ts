//! Состояние установок для одной выдачи. Значения настроек нужны только диалогу.
import { stat } from 'node:fs/promises'
import { knownMarketplaces } from '../marketplace/known-store'
import { installedPluginRows, pluginSwitches } from './installed'
import { mergePluginDeclarations } from './effective-manifest'
import { manifestFiles, pluginManifestObject } from './manifest-file'
import { readMarketplace } from './marketplace-file'
import { splitPluginId } from './plugin-id'

type Declaration = Record<string, any>

export class PluginCards {
  readonly installed = installedPluginRows()
  readonly known = knownMarketplaces()
  private readonly switches = pluginSwitches()
  private readonly markets = new Map<string, Map<string, Declaration>>()
  private readonly files = new Map<string, ReturnType<typeof manifestFiles>>()
  private readonly declarations = new Map<string, Promise<Declaration>>()
  private readonly byName = new Map<string, string[]>()

  constructor() {
    for (const id of Object.keys(this.installed)) {
      const { name } = splitPluginId(id)
      const ids = this.byName.get(name) ?? []
      ids.push(id)
      this.byName.set(name, ids)
    }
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

  private async dependency(requested: string, marketplace: string) {
    const { name } = splitPluginId(requested)
    const qualified = name !== requested
    const exact = qualified || !marketplace ? requested : name + '@' + marketplace
    const ids = this.byName.get(name) ?? []
    const id = this.installed[exact] ? exact : !qualified && ids.length === 1 ? ids[0] : undefined
    return { name, requested, installed: !!id, enabled: !!id && await this.enabled(id) }
  }

  async state(id: string) {
    const installPath = this.installed[id]?.[0]?.installPath
    const isCached = !!installPath && await stat(installPath).then(s => s.isDirectory(), () => false)
    if (!this.installed[id]) return { isInstalled: false as const, isCached, installPath: undefined }
    const manifest = await this.manifest(id)
    const { marketplace } = splitPluginId(id)
    const names = (Array.isArray(manifest.dependencies) ? manifest.dependencies : [])
      .map((dep: unknown) => typeof dep === 'object' && dep && 'name' in dep ? dep.name : dep)
      .filter((name: unknown): name is string => typeof name === 'string' && !!name)
    const schema = manifest.userConfig
    return {
      isInstalled: true as const, isCached, ...(isCached ? { installPath } : {}),
      enabled: await this.enabled(id),
      dependencies: await Promise.all(names.map((name: string) => this.dependency(name, marketplace))),
      hasOptions: isCached && !!schema && typeof schema === 'object' && Object.keys(schema).length > 0,
    }
  }
}
