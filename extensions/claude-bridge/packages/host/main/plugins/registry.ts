import fs from 'fs'
import path from 'path'
import { randomUUID } from 'node:crypto'
import { EXTENSION_LEFT_OUT } from '@kamin/bridge-contracts/component-limits'
import { moveFolder } from '../../move-folder'
import { bridgeHome } from '../bridge-home'
import { readOwn, writeOwn } from '../own-files'
import { PluginCatalog } from './catalog'
import { cacheParent, ownedCache } from './cache-paths'
import { pluginSwitches, type InstalledRow } from './installed'
import { pluginStateChanged } from './plugin-state'

const skip = new Set(EXTENSION_LEFT_OUT)

// Limit in-flight copies and wait for every open file before rollback.
// Copy linked files as regular files, never descend into linked directories.
async function copyTree(source: string, destination: string): Promise<void> {
  const pending = [{ source, destination }]
  const batch: Array<{ from: string; to: string }> = []
  async function flush() {
    const results = await Promise.allSettled(batch.map(file => fs.promises.copyFile(file.from, file.to)))
    const failure = results.find(result => result.status === 'rejected')
    if (failure) throw failure.reason
    batch.length = 0
  }
  while (pending.length) {
    const dir = pending.pop()!
    if (dir.destination !== destination) await fs.promises.mkdir(dir.destination)
    for (const entry of await fs.promises.readdir(dir.source, { withFileTypes: true })) {
      if (skip.has(entry.name)) continue
      const from = path.join(dir.source, entry.name)
      const to = path.join(dir.destination, entry.name)
      if (entry.isDirectory()) pending.push({ source: from, destination: to })
      // Package managers leave links that lead nowhere.
      else if (entry.isFile() || (entry.isSymbolicLink() && (await fs.promises.stat(from).catch(() => null))?.isFile())) {
        batch.push({ from, to })
        if (batch.length === 16) await flush()
      }
    }
  }
  if (batch.length) await flush()
}

function revision(installed: string): string {
  const stat = fs.statSync(installed, { bigint: true, throwIfNoEntry: false })
  return stat ? [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':') : ''
}

/** Bridge's settings with the switches of plugins in them. */
function settings() {
  const data = readOwn('settings')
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
    if (!plugins || typeof plugins !== 'object' || Array.isArray(plugins)) throw new Error('Invalid plugin registry')
    this.plugins = { ...plugins }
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

  async stage(name: string, marketplace: string, version: string, source: string, { revision: sourceRevision, repository }: Pick<InstalledRow, 'repository'> & { revision?: string } = {}): Promise<string> {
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
    await copyTree(from, staging)
    const dir = path.join(parent, 'cache-' + randomUUID())
    await moveFolder(staging, dir)
    this.pending[slot] = dir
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

  commit({ dependencies = [], key, enabled, activate = true }: {
    key: string
    dependencies?: readonly string[]
    enabled?: boolean | null // null removes the plugin and its setting
    activate?: boolean
  }): void {
    if (revision(this.installed) !== this.revision) throw new Error('Installed plugins changed. Retry the operation.')
    // Re-read after asynchronous discovery so unrelated settings changes survive.
    const data = settings()
    const own = data.enabledPlugins
    const flags = pluginSwitches()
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
    const publish = enabled === null || this.staged.size > 0
    if (publish) writeOwn('installedPlugins', { ...this.initial, version: 2, plugins: this.plugins })
    try {
      if (dirty) writeOwn('settings', data)
    } catch (error) {
      if (publish) {
        try {
          if (this.revision) writeOwn('installedPlugins', this.initial)
          else fs.unlinkSync(this.installed)
        } catch (rollback) {
          this.pending.length = 0 // published registry may still point to these files
          throw new AggregateError([error, rollback], 'Failed to restore installed plugins')
        }
      }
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
    this.commit({ key, enabled: null })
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
