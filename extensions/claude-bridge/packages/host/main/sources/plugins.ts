// The marketplaces and plugins of a source, in the form of Claude Code. A plugin comes with its files,
// its switch, options, secrets and data; what Bridge has of these stays.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { bridgeHome } from '../bridge-home'
import { knownMarketplaces, type MarketplaceEntry } from '../marketplace/known-store'
import { copyCatalog } from '../marketplace/catalog-copy'
import { refuseReservedName } from '../marketplace/marketplace-name'
import { displaySource } from '../marketplace/url-auth'
import { changeOwn, readOwn } from '../own-files'
import { mergePluginDeclarations } from '../plugins/effective-manifest'
import { PluginCatalog } from '../plugins/catalog'
import { cacheParent } from '../plugins/cache-paths'
import { pluginDependencies } from '../plugins/dependency-requirements'
import { pluginManifestObjectAsync } from '../plugins/manifest-file'
import { pluginDataDir, splitPluginId } from '../plugins/plugin-id'
import { collectPluginHooks } from '../plugins/hook-declarations'
import { assertValidName } from '../validators'
import { field, isObject, objectOf, put, type Context, type Failed, type Found, type Json } from './found'
import { copyTree } from './tree'

export interface PluginFiles {
  /** The folder of the source: a plugin outside of it stays where it is. */
  root: string
  /** What its plugins keep for themselves. */
  data?: string
  settings: Json
  credentials: Json
  marketplaces: Json
  installed: Json
  /** Of a source that has its plugins in another form. */
  form?: {
    manifest(folder: string): Json
    /** What is different about the plugin in Bridge. */
    notes(folder: string): Promise<string[]>
    /** Changes a copy of it into the form of Claude Code. */
    change(copy: string, from: string): Promise<void>
  }
}

const isInside = (folder: string, file: string): boolean => {
  const relative = path.relative(folder, file)
  return relative !== '' && !path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..'
}

function findMarketplaces({ mark }: Context, { root, marketplaces: theirs }: PluginFiles): Found[] {
  return Object.entries(theirs).flatMap(([name, entry]): Found[] => {
    if (!isObject(entry) || !isObject(entry.source)) return []
    const shown = displaySource(entry.source)
    const own = objectOf(field(knownMarketplaces(), name))
    return [{
      kind: 'marketplace', id: name, name, description: String(shown.repo ?? shown.url ?? shown.path ?? ''),
      theirs: mark(entry.source), ours: own.source === undefined ? undefined : mark(own.source),
      async take(step) {
        assertValidName(name, 'marketplace name')
        // What Bridge has under this name from before stays usable.
        if (own.source === undefined) refuseReservedName(name)
        const from = String(entry.installLocation ?? '')
        const copied = isInside(root, from)
        const to = path.join(bridgeHome().marketplaces, name)
        // An earlier full checkout may be the only offline copy of its plugins.
        if ((copied || own.installLocation === to) && fs.existsSync(to) && (!own.catalogOrigin || own.installLocation !== to)) {
          throw new Error('This marketplace already has a local copy. Remove it before replacing it.')
        }
        if (copied) await copyCatalog(from, to, step)
        const saved = { ...entry, installLocation: copied ? to : from } as MarketplaceEntry
        if (copied) {
          saved.catalogOrigin = from
          // Do not fetch a missing checkout at startup for a snapshot.
          saved.autoUpdate ??= false
        } else delete saved.catalogOrigin
        await changeOwn('knownMarketplaces', known => put(known, name, saved))
        return mark(entry.source)
      },
    }]
  })
}

type Row = Json & { installPath: string }
const rowsOf = (installed: Json, id: string): Row[] => {
  const rows = field(objectOf(installed.plugins), id)
  return Array.isArray(rows) ? rows.filter((row): row is Row => isObject(row) && typeof row.installPath === 'string') : []
}
/** What tells one copy of a plugin from another: files inside of it are not compared. */
const versions = (rows: Row[]): unknown =>
  rows.map((row) => [row.projectPath ?? '', row.version && row.version !== 'unknown' ? row.version : row.gitCommitSha ?? '']).sort()

/** Another copy with the same name may be in use: it stays, and this one gets a name of its own. */
async function copyFiles(id: string, from: string, { root, form }: PluginFiles, step?: (part: number) => void): Promise<string> {
  const { name, marketplace } = splitPluginId(id)
  const parent = cacheParent(name, marketplace)
  if (!isInside(root, from)) return from
  if (!fs.existsSync(from)) throw new Error(`Its files are not in ${from}`)
  const base = path.join(parent, path.basename(from))
  const to = fs.existsSync(base) ? `${base}-${randomUUID().slice(0, 8)}` : base
  await copyTree(from, to, { step, change: form && ((copy) => form.change(copy, from)) })
  return to
}

async function bringValues(id: string, { settings, credentials }: PluginFiles) {
  const secrets = field(objectOf(credentials.pluginSecrets), id)
  const saved = field(objectOf(settings.pluginConfigs), id)
  const on = field(objectOf(settings.enabledPlugins), id)
  const add = (target: Json, group: string, value: unknown) => {
    const all = { ...objectOf(target[group]) }
    put(all, id, value)
    target[group] = all
  }
  let hasValues = field(objectOf(readOwn('settings').pluginConfigs), id) !== undefined
  if (!hasValues) await changeOwn('credentials', mine => {
    hasValues = field(objectOf(mine.pluginSecrets), id) !== undefined
    if (secrets === undefined || hasValues) return false
    add(mine, 'pluginSecrets', secrets)
  })
  await changeOwn('settings', own => {
    if (saved !== undefined && !hasValues && field(objectOf(own.pluginConfigs), id) === undefined) add(own, 'pluginConfigs', saved)
    if (typeof on === 'boolean' && field(objectOf(own.enabledPlugins), id) === undefined) add(own, 'enabledPlugins', on)
  })
}

async function onePlugin({ mark }: Context, files: PluginFiles, catalogs: PluginCatalog, id: string, rows: Row[], own: Row[]): Promise<Found> {
  const { name, marketplace } = splitPluginId(id)
  const { installPath: from } = rows[0]!
  const local = files.form ? files.form.manifest(from) : objectOf(await pluginManifestObjectAsync(from))
  const market = field(files.marketplaces, marketplace)
  const entry = isObject(market) && typeof market.installLocation === 'string' ? catalogs.entry(name, marketplace) : null
  const manifest = mergePluginDeclarations(from, name, entry ?? null, local)
  const wanted = [
    ...(isObject(field(files.marketplaces, marketplace)) ? [`marketplace/${marketplace}`] : []),
    ...pluginDependencies(manifest, marketplace).filter((one) => rowsOf(files.installed, one.id).length).map((one) => `plugin/${one.id}`),
  ]
  const hooks = Object.keys(collectPluginHooks(from, manifest))
  const [here, there] = [own[0]?.version, rows[0]!.version]
  return {
    kind: 'plugin', id, name, needs: wanted, notes: await files.form?.notes(from), ...(hooks.length ? { hooks } : {}),
    ...(here && there && here !== there ? { change: `${here} → ${there}` } : {}),
    off: field(objectOf(files.settings.enabledPlugins), id) === false || undefined,
    description: [marketplace, rows[0]!.version, manifest.description].filter((part) => typeof part === 'string' && part).join(' · '),
    theirs: mark(versions(rows)), ours: own.length ? mark(versions(own)) : undefined,
    async take(step) {
      const moved = new Map<string, string>()
      for (const { installPath } of rows)
        if (!moved.has(installPath)) moved.set(installPath, await copyFiles(id, installPath, files, step))
      const data = pluginDataDir(id)
      const theirData = files.data && path.join(files.data, path.basename(data))
      if (theirData && fs.existsSync(theirData) && !fs.existsSync(data)) await copyTree(theirData, data)
      await bringValues(id, files)
      await changeOwn('installedPlugins', installed => {
        const plugins = { ...objectOf(installed.plugins) }
        put(plugins, id, rows.map((row) => ({ ...row, installPath: moved.get(row.installPath) })))
        Object.assign(installed, { version: 2, plugins })
      })
      return mark(versions(rows))
    },
  }
}

export async function findPlugins(context: Context, files: PluginFiles, failed: Failed): Promise<Found[]> {
  // Lists of an older form name no folders of the plugins.
  const ids = (files.installed.version ?? 2) === 2 ? Object.keys(objectOf(files.installed.plugins)) : []
  const own = readOwn('installedPlugins')
  const roots = Object.entries(files.marketplaces).flatMap(([name, entry]) =>
    isObject(entry) && typeof entry.installLocation === 'string' ? [[name, entry.installLocation]] : [])
  const catalogs = new PluginCatalog(Object.fromEntries(roots))
  const plugins: Found[] = []
  for (const id of ids) {
    const rows = rowsOf(files.installed, id)
    if (!rows.length) continue
    try { plugins.push(await onePlugin(context, files, catalogs, id, rows, rowsOf(own, id))) } catch (error) { failed(rows[0]!.installPath, error) }
  }
  return [...findMarketplaces(context, files), ...plugins]
}
