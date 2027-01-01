import fs from 'fs'
import path from 'path'
import { moveFolder } from '../../move-folder'
import { bridgeHome } from '../bridge-home'
import { changeOwn, readOwn } from '../own-files'
import { PluginCatalog } from './catalog'
import { cacheParent, ownedCache } from './cache-paths'
import { pluginSwitches, type InstalledRow } from './installed'
import { stageFolders } from './imported-folder'
import { cacheName, copyTree, sameTree } from './plugin-files'
import { pluginStateChanged } from './plugin-state'
import { isRecord } from '@kamin/bridge-contracts/is-record'

function revision(installed: string): string {
  const stat = fs.statSync(installed, { bigint: true, throwIfNoEntry: false })
  return stat ? [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':') : ''
}

/** Bridge's settings with the switches of plugins in them. */
function settings(data = readOwn('settings')) {
  data.enabledPlugins ??= {}
  if (typeof data.enabledPlugins !== 'object' || Array.isArray(data.enabledPlugins)) throw new Error('Invalid enabledPlugins')
  return data
}

// One metadata snapshot per mutation. New payloads are private until publication.
// Other readers (including running Windows sessions) keep their previous paths.
export class PluginRegistry {
  private readonly installed = bridgeHome().installedPlugins
  private readonly revision: string
  private readonly initial: Record<string, any>
  readonly enabled: Readonly<Record<string, boolean>>
  readonly plugins: Record<string, InstalledRow[]>
  private readonly known: ReadonlySet<string>
  private readonly staged = new Set<string>()
  private readonly pending: string[] = []

  constructor(readonly catalog = new PluginCatalog()) {
    this.revision = revision(this.installed)
    this.initial = readOwn('installedPlugins')
    const plugins = this.initial.plugins === undefined ? {} : this.initial.plugins
    if (!isRecord(plugins)) throw new Error('Invalid plugin registry')
    this.plugins = { ...(plugins as Record<string, InstalledRow[]>) }
    this.known = new Set(Object.keys(plugins))
    settings()
    this.enabled = Object.fromEntries(pluginSwitches())
  }

  /** Its files were put aside by this change. */
  isStaged(id: string): boolean {
    return this.staged.has(id)
  }

  /** What was installed before this change. */
  before(id: string): InstalledRow | undefined {
    return (this.initial.plugins as Record<string, InstalledRow[]> | undefined)?.[id]?.[0]
  }

  async stage(name: string, marketplace: string, version: string, source: string, { revision: sourceRevision, repository, folders }: Pick<InstalledRow, 'repository'> & { revision?: string; folders?: string[] } = {}): Promise<string> {
    const parent = cacheParent(name, marketplace)
    const from = await fs.promises.realpath(source)
    if (!(await fs.promises.stat(from)).isDirectory()) throw new Error('Expected a plugin directory')
    await fs.promises.mkdir(parent, { recursive: true })
    const relative = path.relative(from, await fs.promises.realpath(parent))
    if (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)) {
      throw new Error('Cannot copy a plugin into its own source')
    }
    const staging = await fs.promises.mkdtemp(path.join(parent, '.staging-'))
    const slot = this.pending.push(staging) - 1
    if (folders) await stageFolders(from, staging, folders)
    else await copyTree(from, staging, this.catalog.outsidePlugin(name, marketplace, from))
    const base = path.join(parent, await cacheName(staging))
    let dir = base
    for (let suffix = 1; ; suffix++) {
      const existing = await fs.promises.lstat(dir).catch(error => {
        if (error.code !== 'ENOENT') throw error
        return undefined
      })
      if (!existing) {
        await moveFolder(staging, dir)
        this.pending[slot] = dir
        break
      }
      if (existing.isDirectory() && await sameTree(staging, dir)) {
        // Only the private staging directory belongs to this transaction.
        // A failed check must never discard a copy another chat still uses.
        await fs.promises.rm(staging, { recursive: true, force: true })
        this.pending.splice(slot, 1)
        break
      }
      dir = base + '-' + suffix
    }
    const now = new Date().toISOString()
    const key = name + '@' + marketplace
    const previous = this.plugins[key]?.[0]
    this.plugins[key] = [{
      scope: previous?.scope ?? 'user', installPath: dir, version,
      ...(previous?.projectPath ? { projectPath: previous.projectPath } : {}),
      ...(sourceRevision ? { sourceRevision } : {}),
      ...(repository ? { repository } : {}),
      installedAt: previous?.installedAt || now, lastUpdated: now,
    }]
    this.staged.add(key)
    return dir
  }

  /** The installed copy is what `sourceRevision` holds: only the record of it changes. */
  async noteRevision(key: string, sourceRevision: string): Promise<void> {
    this.assertCurrent()
    const [row, ...rest] = this.plugins[key] ?? []
    if (!row) return
    this.plugins[key] = [{ ...row, sourceRevision }, ...rest]
    await this.writeRegistry()
  }

  private writeRegistry(follow?: () => Promise<void>) {
    return changeOwn('installedPlugins', data => {
      this.assertCurrent()
      data.version = 2
      data.plugins = this.plugins
    }, follow)
  }

  private assertCurrent(): void {
    if (revision(this.installed) !== this.revision) throw new Error('Installed plugins changed. Retry the operation.')
  }

  async commit({ dependencies = [], key, enabled, activate = true }: {
    key: string
    dependencies?: readonly string[]
    enabled?: boolean | null // null removes the plugin and its setting
    activate?: boolean
  }): Promise<void> {
    const publish = enabled === null || this.staged.size > 0
    const switches = () => changeOwn('settings', data => {
      if (!publish) this.assertCurrent()
      settings(data)
      const own = data.enabledPlugins
      const flags = new Map(Object.entries(own).filter((one): one is [string, boolean] => typeof one[1] === 'boolean'))
      if (enabled === undefined && flags.get(key) !== this.enabled[key]) {
        throw new Error('Plugin state changed. Retry the update.')
      }
      let dirty = false
      const turn = (id: string, on: boolean | undefined) => {
        if (on === undefined || own[id] === on) return
        own[id] = on
        dirty = true
      }
      for (const id of dependencies) {
        if (!activate && (this.known.has(id) || flags.has(id))) continue
        turn(id, activate)
      }
      if (enabled !== null) turn(key, enabled ?? flags.get(key))
      else if (Object.hasOwn(own, key)) { delete own[key]; dirty = true }
      return dirty
    })
    try {
      if (publish) await this.writeRegistry(switches)
      else await switches()
    } catch (error) {
      if (error instanceof AggregateError) this.pending.length = 0 // The registry may still point to staged files.
      throw error
    }
    this.pending.length = 0
  }

  async uninstall(name: string, marketplace: string): Promise<void> {
    const key = name + '@' + marketplace
    const entry = this.plugins[key]?.[0]
    if (!entry) return
    const target = entry.installPath
    delete this.plugins[key]
    await this.commit({ key, enabled: null })
    // An imported registry can point to a developer checkout outside our cache.
    if (!ownedCache(name, marketplace, target)) return
    if (Object.values(this.plugins).some(rows => rows.some(row => row.installPath === target))) return
    await fs.promises.rm(target, { recursive: true, force: true })
  }

  async discard(): Promise<void> {
    for (const dir of this.pending) await fs.promises.rm(dir, { recursive: true, force: true })
  }
}

// Serialize only registry work. File pickers and runtime reloads stay outside.
let tail = Promise.resolve()
export function changePlugins<T>(run: (registry: PluginRegistry) => Promise<T>, catalog?: PluginCatalog): Promise<T> {
  const result = tail.then(async () => {
    const registry = new PluginRegistry(catalog)
    try { return await run(registry) } finally {
      await registry.discard()
      pluginStateChanged('changed')
    }
  })
  tail = result.then(() => {}, () => {})
  return result
}
