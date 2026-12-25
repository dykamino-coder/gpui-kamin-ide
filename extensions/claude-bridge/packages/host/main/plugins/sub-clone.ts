// ============================================================================
// Updates of installed marketplace plugins. `resolvePluginSource` brings a
// repository of the plugin's own to the commit the marketplace declares; the
// marketplace's own folders are current after its pull. The installed copy
// follows either one here.
// ============================================================================

import fs from 'fs'
import path from 'path'
import { runGit } from '../lib/git-async'
import { publishPlugin } from './publish'
import { readJsonObject } from '../json-settings'
import { findMarketplaceFile, pluginManifestObject } from './manifest-file'
import { installedPluginRows } from './installed'
import { marketplaceEntries, pluginSource, resolvePluginSource } from './source'

export interface SourceUpdate {
  pluginName: string
  ok: boolean
  dir?: string
  revision?: string
  error?: string
  skipped?: 'no-git' | 'not-listed' | 'current' | 'read-only'
}

/** Brings one plugin's files to what the marketplace declares now. */
export async function updatePluginSource(baseDir: string, marketplace: string, pluginName: string): Promise<SourceUpdate> {
  const entry = marketplaceEntries(readJsonObject(findMarketplaceFile(baseDir) ?? '')).find(row => row.name === pluginName)
  if (!entry) return { pluginName, ok: true, skipped: 'not-listed' }
  return updateEntry(baseDir, marketplace, entry)
}

/** Changes exactly when Git has another version of the folder. */
async function folderRevision(baseDir: string, dir: string): Promise<string | undefined> {
  if (!fs.existsSync(path.join(baseDir, '.git'))) return undefined
  const folder = path.relative(baseDir, dir).replaceAll('\\', '/')
  return runGit(['rev-parse', '--verify', '--quiet', `HEAD:${folder}`], { cwd: baseDir, timeoutMs: 10_000 })
    .then(result => result.stdout.trim(), () => undefined)
}

async function updateEntry(baseDir: string, marketplace: string, entry: any): Promise<SourceUpdate> {
  const pluginName: string = entry.name
  const source = pluginSource(entry, baseDir)
  if (source.kind === 'unavailable') return { pluginName, ok: false, error: source.error }
  if (source.kind === 'local') {
    const revision = await folderRevision(baseDir, source.dir)
    return revision ? { pluginName, ok: true, dir: source.dir, revision } : { pluginName, ok: true, skipped: 'no-git' }
  }
  const { dir, revision, error } = await resolvePluginSource(entry, marketplace, baseDir)
  if (!dir) return { pluginName, ok: false, error }
  return revision ? { pluginName, ok: true, dir, revision } : { pluginName, ok: true, skipped: 'no-git' }
}

/** Updates the sources of the marketplace's installed plugins, one at a time.
 *  Those of another folder are updated there, or here by the person's own click.
 *  A plugin nobody installed is downloaded when it is installed or previewed. */
export async function updateInstalledSources(baseDir: string, marketplace: string): Promise<SourceUpdate[]> {
  const installed = installedPluginRows()
  const results: SourceUpdate[] = []
  for (const entry of marketplaceEntries(readJsonObject(findMarketplaceFile(baseDir) ?? ''))) {
    const copy = installed[`${entry.name}@${marketplace}`]?.[0]
    if (!copy) continue
    if (copy.source !== 'bridge') { results.push({ pluginName: entry.name, ok: true, skipped: 'read-only' }); continue }
    const source = pluginSource(entry, baseDir)
    // The installed copy is the pinned commit: no need to ask its repository.
    const current = source.kind === 'git' && !!source.sha && source.sha === copy.sourceRevision
    results.push(current ? { pluginName: entry.name, ok: true, skipped: 'current' } : await updateEntry(baseDir, marketplace, entry))
  }
  return results
}

// An unchanged source can still need a repair after a failed previous copy.
// A missing revision must never turn a background refresh into a new install.
export async function syncPluginCacheFromSubClone(
  pluginName: string, marketplace: string, baseDir: string, revision?: string,
  source = path.join(baseDir, 'plugins', pluginName),
) {
  try {
    if (!revision) throw new Error('Missing plugin revision')
    const manifest = pluginManifestObject(source) ?? {}
    const market = manifest.version ? undefined : readJsonObject(findMarketplaceFile(baseDir) ?? '')
    const entry = market?.plugins?.find((p: { name: string }) => p.name === pluginName)
    const version = String(manifest.version ?? entry?.version ?? '1.0.0')
    const publication = await publishPlugin({ name: pluginName, marketplace, version, source, preserveEnabled: true, update: { revision, manifest } })
    return { ok: true as const, changed: !!publication, version, publication }
  } catch (error) {
    return { ok: false as const, changed: false, error: error instanceof Error ? error.message : String(error) }
  }
}
