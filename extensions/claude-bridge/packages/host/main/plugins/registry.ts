import fs from 'fs'
import path from 'path'
import { randomUUID } from 'node:crypto'
import { bridgeHome } from '../bridge-home'
import { readOwn, writeOwn } from '../own-files'
import { PluginCatalog } from './catalog'
import { cacheParent, ownedCache } from './cache-paths'
import { installedPluginRows, pluginSwitches, type InstalledRow } from './installed'
import { pluginDataDirs } from './plugin-id'
import { pluginStateChanged } from './plugin-state'

const skip = new Set(['node_modules', '.git', '__pycache__', '.venv'])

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
      else if (entry.isFile() || (entry.isSymbolicLink() && (await fs.promises.stat(from)).isFile())) {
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

/** A plugin's data, for its new copy. What is no file, like a socket of a running server, stays. */
async function copyData(from: string, to: string): Promise<void> {
  await fs.promises.cp(from, to, { recursive: true, filter: async (file) => {
    const stat = await fs.promises.lstat(file)
    return stat.isFile() || stat.isDirectory() || stat.isSymbolicLink()
  } })
}

// One metadata snapshot per mutation. It shows the plugins of every folder and
// changes Bridge's own only. New payloads are private until publication.
// Other readers (including running Windows sessions) keep their previous paths.
export class PluginRegistry {
  readonly catalog = new PluginCatalog()
  private readonly installed = bridgeHome().installedPlugins
  private readonly before: string
  private readonly initial: Record<string, any>
  private readonly own: Record<string, any[]>
  readonly enabled: Readonly<Record<string, boolean>>
  /** In every folder, the used one first. */
  readonly plugins: Record<string, InstalledRow[]> = installedPluginRows()
  private readonly known = new Set(Object.keys(this.plugins))
  private readonly staged = new Set<string>()
  private readonly pending: string[] = []

  constructor() {
    const before = revision(this.installed)
    this.initial = readOwn('installedPlugins')
    this.before = fs.existsSync(this.installed) ? before : ''
    const plugins = this.initial.plugins === undefined ? {} : this.initial.plugins
    if (!plugins || typeof plugins !== 'object' || Array.isArray(plugins)) throw new Error('Invalid plugin registry')
    this.own = { ...plugins }
    settings()
    this.enabled = Object.fromEntries(pluginSwitches())
  }

  async stage(name: string, marketplace: string, version: string, source: string, sourceRevision?: string): Promise<string> {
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
    fs.renameSync(staging, dir)
    this.pending[slot] = dir
    const now = new Date().toISOString()
    const key = name + '@' + marketplace
    const [previous, ...others] = this.plugins[key] ?? []
    const mine = previous?.source === 'bridge'
    if (previous && !mine) await this.takeData(key)
    const row = {
      scope: previous?.scope ?? 'user', installPath: dir, version,
      ...(previous?.projectPath ? { projectPath: previous.projectPath } : {}),
      ...(sourceRevision ? { sourceRevision } : {}),
      installedAt: (mine && previous.installedAt) || now, lastUpdated: now,
    }
    this.own[key] = [row]
    this.plugins[key] = [{ ...row, source: 'bridge' }, ...(previous && !mine ? [previous] : []), ...others]
    this.staged.add(key)
    return dir
  }

  /** A copy of another folder's plugin starts with the data it has there. */
  private async takeData(key: string): Promise<void> {
    const { bridge, claude } = pluginDataDirs(key)
    if (fs.existsSync(bridge) || !fs.existsSync(claude)) return
    this.pending.push(bridge)
    await copyData(claude, bridge)
  }

  commit({ dependencies = [], key, enabled, activate = true }: {
    key: string
    dependencies?: readonly string[]
    enabled?: boolean | null // null removes the plugin and its setting
    activate?: boolean
  }): void {
    if (revision(this.installed) !== this.before) throw new Error('Installed plugins changed. Retry the operation.')
    // Re-read after asynchronous discovery so unrelated settings changes survive.
    const data = settings()
    const own = data.enabledPlugins
    const flags = pluginSwitches()
    if (enabled === undefined && flags.get(key) !== this.enabled[key]) {
      throw new Error('Plugin state changed. Retry the update.')
    }
    let dirty = false
    // A new copy gets a switch of its own: the other folder's may go away with that plugin.
    const turn = (id: string, on: boolean | undefined) => {
      if (on === undefined || own[id] === on || (flags.get(id) === on && !this.staged.has(id))) return
      own[id] = on
      dirty = true
    }
    for (const id of dependencies) {
      if (!activate && (this.known.has(id) || flags.has(id))) continue
      turn(id, activate)
    }
    if (enabled !== null) turn(key, enabled ?? flags.get(key))
    // Removing Bridge's copy must not start another folder's.
    else if (this.plugins[key]?.length) { own[key] = false; dirty = true }
    else if (Object.hasOwn(own, key)) { delete own[key]; dirty = true }
    const publish = enabled === null || this.staged.size > 0
    if (publish) writeOwn('installedPlugins', { ...this.initial, version: 2, plugins: this.own })
    try {
      if (dirty) writeOwn('settings', data)
    } catch (error) {
      if (publish) {
        try {
          if (this.before) writeOwn('installedPlugins', this.initial)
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
    const entry = this.own[key]?.[0]
    if (!entry) {
      if (this.plugins[key]?.length) throw new Error(key + ' is installed in Claude Code. Turn it off here, or uninstall it there.')
      return
    }
    const target = entry.installPath
    delete this.own[key]
    this.plugins[key] = this.plugins[key]?.filter(row => row.source !== 'bridge') ?? []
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
export function changePlugins<T>(run: (registry: PluginRegistry) => Promise<T>): Promise<T> {
  const result = tail.then(async () => {
    const registry = new PluginRegistry()
    try { return await run(registry) } finally {
      await registry.discard()
      pluginStateChanged('changed')
    }
  })
  tail = result.then(() => {}, () => {})
  return result
}
