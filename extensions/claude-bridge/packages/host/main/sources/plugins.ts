// The marketplaces and plugins of a source, in the form of Claude Code. A plugin comes with its files,
// its switch, options, secrets and data; what Bridge has of these stays.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { bridgeHome } from '../bridge-home'
import { knownMarketplaces, type MarketplaceEntry } from '../marketplace/known-store'
import { refuseReservedName } from '../marketplace/marketplace-name'
import { displaySource } from '../marketplace/url-auth'
import { changeOwn, readOwn } from '../own-files'
import { cacheParent } from '../plugins/cache-paths'
import { pluginDependencies } from '../plugins/dependency-requirements'
import { pluginManifestObjectAsync } from '../plugins/manifest-file'
import { pluginDataDir, splitPluginId } from '../plugins/plugin-id'
import { collectPluginHooks } from '../plugins/hook-declarations'
import { assertValidName } from '../validators'
import { assertCopy, ChangedCopy, field, isObject, objectOf, put, type Context, type CopyReport, type Failed, type Found, type Json } from './found'
import { hooksOf, whatRuns } from './settings'
import { copyTree, readTree } from './tree'
import { changeTogether } from './paired'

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
      proof: mark([entry, own]), theirs: mark(entry.source), ours: own.source === undefined ? undefined : mark(own.source),
      async take(report) {
        assertValidName(name, 'marketplace name')
        // What Bridge has under this name from before stays usable.
        if (own.source === undefined) refuseReservedName(name)
        const from = String(entry.installLocation ?? '')
        const copied = isInside(root, from)
        const to = path.join(bridgeHome().marketplaces, name)
        const publish = () => changeOwn('knownMarketplaces', known => {
          assertCopy(mark, own, objectOf(field(known, name)))
          put(known, name, { ...entry, installLocation: copied ? to : from } as MarketplaceEntry)
        })
        if (copied) await copyTree(from, to, { report, publish })
        else await publish()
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
async function copyFiles(id: string, from: string, { root, form }: PluginFiles, check: (folder: string) => Promise<void>, report: CopyReport): Promise<string> {
  const { name, marketplace } = splitPluginId(id)
  const parent = cacheParent(name, marketplace)
  if (!isInside(root, from)) { await check(from); return from }
  if (!fs.existsSync(from)) throw new Error(`Its files are not in ${from}`)
  const base = path.join(parent, path.basename(from))
  const to = fs.existsSync(base) ? `${base}-${randomUUID().slice(0, 8)}` : base
  await copyTree(from, to, { report, check, change: form && ((copy) => form.change(copy, from)) })
  return to
}

// Without an explicit switch an installed plugin can be on. Apply an incoming
// restriction before publication, never overwriting a local decision.
async function keepOff(id: string, report: CopyReport) {
  let changed = false
  await changeOwn('settings', own => {
    if (field(objectOf(own.enabledPlugins), id) !== undefined) return false
    own.enabledPlugins = { ...objectOf(own.enabledPlugins), [id]: false }
    changed = true
  })
  if (changed) report.kept.add('The plugin switch was set to off.')
}

function options(id: string, settings: Json, credentials: Json) {
  return {
    saved: field(objectOf(settings.pluginConfigs), id),
    secrets: field(objectOf(credentials.pluginSecrets), id),
    on: field(objectOf(settings.enabledPlugins), id),
  }
}

type Options = ReturnType<typeof options>

// An existing local choice wins. Never mix a private option with unrelated public settings.
function missingOptions(source: Options, local: Options, mark: Context['mark']): Options {
  const compatible = (key: 'saved' | 'secrets') =>
    local[key] === undefined || (source[key] !== undefined && mark(source[key]) === mark(local[key]))
  return {
    saved: local.saved === undefined && compatible('secrets') ? source.saved : undefined,
    secrets: local.secrets === undefined && compatible('saved') ? source.secrets : undefined,
    on: local.on === undefined && typeof source.on === 'boolean' ? source.on : undefined,
  }
}

async function bringValues(id: string, source: Options, local: Options, mark: Context['mark'], report: CopyReport) {
  const { saved, secrets, on } = missingOptions(source, local, mark)
  const add = (target: Json, group: string, value: unknown) => {
    const all = { ...objectOf(target[group]) }
    put(all, id, value)
    target[group] = all
  }
  // Follow the same lock order as plugin option edits: settings, then secrets.
  await changeTogether(report, 'Plugin settings were saved, but its private options were not.', 'settings', own => {
    assertCopy(mark, local, options(id, own, readOwn('credentials')))
    if (saved !== undefined) add(own, 'pluginConfigs', saved)
    if (on !== undefined) add(own, 'enabledPlugins', on)
  }, async () => {
    if (secrets !== undefined) await changeOwn('credentials', mine => {
      if (field(objectOf(mine.pluginSecrets), id) !== undefined) throw new ChangedCopy()
      add(mine, 'pluginSecrets', secrets)
    })
  })
}

async function onePlugin(context: Context, files: PluginFiles, id: string, rows: Row[], own: Row[], local: Options): Promise<Found> {
  const { name, marketplace } = splitPluginId(id)
  const { mark } = context
  const { installPath: from } = rows[0]!
  const manifest = files.form ? files.form.manifest(from) : objectOf(await pluginManifestObjectAsync(from))
  const wanted = [
    ...(isObject(field(files.marketplaces, marketplace)) ? [`marketplace/${marketplace}`] : []),
    ...pluginDependencies(manifest, marketplace).filter((one) => rowsOf(files.installed, one.id).length).map((one) => `plugin/${one.id}`),
  ]
  const events = new Set<string>()
  const notes = await files.form?.notes(from) ?? []
  const fingerprints = new Map<string, string>()
  const inspect = async (folder: string, describe = false) => {
    const info = files.form ? files.form.manifest(folder) : objectOf(await pluginManifestObjectAsync(folder))
    const declarations = collectPluginHooks(folder, info)
    if (describe) {
      for (const event of Object.keys(declarations)) events.add(event)
      for (const { matcher, handler } of hooksOf(declarations)) {
        const label = [rows.length > 1 && folder, matcher, whatRuns(handler)].filter(Boolean).join(' · ')
        if (label) notes.push(label)
      }
    }
    const script = Object.keys(declarations).length && fs.existsSync(folder) ? (await readTree(folder, context)).print : undefined
    return mark([info, declarations, script])
  }
  for (const { installPath } of rows) fingerprints.set(installPath, await inspect(installPath, true))
  const hooks = [...events]
  const source = options(id, files.settings, files.credentials)
  const { on } = source
  const proof = mark([rows, own, source, local, [...fingerprints]])
  const theirs = mark(versions(rows))
  const hereVersion = own.length ? mark(versions(own)) : undefined
  const missing = missingOptions(source, local, mark)
  const settingsOnly = hereVersion === theirs && Object.values(missing).some(value => value !== undefined)

  if (settingsOnly && missing.on !== undefined) notes.push(missing.on ? 'Turn this plugin on' : 'Turn this plugin off')
  const [here, there] = [own[0]?.version, rows[0]!.version]
  return {
    kind: 'plugin', id, name, proof, needs: wanted, notes, ...(hooks.length ? { hooks } : {}),
    ...(here && there && here !== there ? { change: `${here} → ${there}` } : {}),
    off: on === false || undefined,
    description: [marketplace, rows[0]!.version, manifest.description].filter((part) => typeof part === 'string' && part).join(' · '),
    theirs, ours: settingsOnly ? mark([hereVersion, missing]) : hereVersion,
    ...(settingsOnly && { settingsOnly: true as const }),
    async take(report) {
      if (settingsOnly) {
        // Hold the registry queue without rewriting it or copying the cache again.
        await changeOwn('installedPlugins', async installed => {
          assertCopy(mark, own, rowsOf(installed, id))
          report.kept.add('The plugin is registered, but setup did not finish.')
          await bringValues(id, source, local, mark, report)
          return false
        })
        return theirs
      }
      const moved = new Map<string, string>()
      for (const { installPath } of rows) {
        if (moved.has(installPath)) continue
        const check = async (copy: string) => {
          if (await inspect(copy) !== fingerprints.get(installPath)) throw new ChangedCopy()
        }
        const target = await copyFiles(id, installPath, files, check, report)
        moved.set(installPath, target)
        if (target !== installPath) report.kept.add('Plugin files were copied to the cache.')
      }
      const data = pluginDataDir(id)
      const theirData = files.data && path.join(files.data, path.basename(data))
      if (theirData && fs.existsSync(theirData) && !fs.existsSync(data)) {
        await copyTree(theirData, data, { report })
        report.kept.add('Plugin data was copied.')
      }
      await changeTogether(report, 'The plugin was registered, but setup did not finish.', 'installedPlugins', async installed => {
        assertCopy(mark, own, rowsOf(installed, id))
        if (on === false) await keepOff(id, report)
        const plugins = { ...objectOf(installed.plugins) }
        put(plugins, id, rows.map((row) => ({ ...row, installPath: moved.get(row.installPath) })))
        Object.assign(installed, { version: 2, plugins })
      }, () => bringValues(id, source, on === false && local.on === undefined ? { ...local, on: false } : local, mark, report))
      return theirs
    },
  }
}

export async function findPlugins(context: Context, files: PluginFiles, failed: Failed): Promise<Found[]> {
  // Lists of an older form name no folders of the plugins.
  const ids = (files.installed.version ?? 2) === 2 ? Object.keys(objectOf(files.installed.plugins)) : []
  const own = readOwn('installedPlugins')
  const settings = readOwn('settings')
  const credentials = readOwn('credentials')
  const plugins: Found[] = []
  for (const id of ids) {
    const rows = rowsOf(files.installed, id)
    if (!rows.length) continue
    try { plugins.push(await onePlugin(context, files, id, rows, rowsOf(own, id), options(id, settings, credentials))) } catch (error) { failed(rows[0]!.installPath, error) }
  }
  return [...findMarketplaces(context, files), ...plugins]
}
