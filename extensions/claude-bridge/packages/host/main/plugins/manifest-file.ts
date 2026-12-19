// Reads a plugin's manifest from disk in the shared load order
// (contracts/plugin-manifest.ts): the one place the host names manifest files.
// Only candidates that exist are read, each once per call.
import fs from 'node:fs'
import path from 'node:path'
import {
  PLUGIN_MANIFEST_CANDIDATES,
  PLUGIN_MARKETPLACE_CANDIDATES,
  choosePluginManifest,
  type PluginManifestChoice,
} from '@kamin/bridge-contracts/plugin-manifest'

export type FoundManifest = PluginManifestChoice & { file: string }

function parse(raw: string): unknown {
  try {
    return JSON.parse(raw.replace(/^\uFEFF/, ''))
  } catch {
    return undefined
  }
}

/** A reader of the plugin's files by relative path that reads each existing one once. */
export function pluginFileReader(pluginRoot: string): (relative: string) => unknown {
  const seen = new Map<string, unknown>()
  return relative => {
    if (!seen.has(relative)) {
      const file = path.join(pluginRoot, relative)
      let value: unknown
      if (fs.existsSync(file)) {
        try { value = parse(fs.readFileSync(file, 'utf8')) } catch { value = undefined }
      }
      seen.set(relative, value)
    }
    return seen.get(relative)
  }
}

/** The plugin's manifest with its format and absolute path, or undefined for a
 *  manifest-less plugin. A manifest this reader cannot load carries `error`. */
export function findPluginManifest(pluginRoot: string, read = pluginFileReader(pluginRoot)): FoundManifest | undefined {
  const choice = choosePluginManifest(read)
  return choice && { ...choice, file: path.join(pluginRoot, choice.path) }
}

/** The loadable manifest object, or undefined (absent, malformed or unsupported). */
export function pluginManifestObject(pluginRoot: string): Record<string, unknown> | undefined {
  const choice = findPluginManifest(pluginRoot)
  return choice && !choice.error ? choice.manifest : undefined
}

/** Asynchronous form for scans that read on the event loop (and can be cancelled
 *  between reads). As Codex's lookup, a candidate whose folder is absent is skipped
 *  unread; the root `plugin.json` is always tried. */
export async function pluginManifestObjectAsync(pluginRoot: string): Promise<Record<string, unknown> | undefined> {
  const values = new Map<string, unknown>()
  for (const candidate of PLUGIN_MANIFEST_CANDIDATES) {
    const file = path.join(pluginRoot, candidate.path)
    if (!fs.existsSync(path.dirname(file))) continue
    values.set(candidate.path, parse(await fs.promises.readFile(file, 'utf8').catch(() => '')))
    const choice = choosePluginManifest(relative => values.get(relative))
    if (choice) return choice.error ? undefined : choice.manifest
  }
  return undefined
}

/** True when the directory has a manifest file in any format, without reading it
 *  (a root `plugin.json` counts, as the legacy manifest Bridge has always read). */
export function hasPluginManifest(pluginRoot: string): boolean {
  return PLUGIN_MANIFEST_CANDIDATES.some(c => fs.existsSync(path.join(pluginRoot, c.path)))
}

/** The first marketplace catalogue file under a root, or undefined. */
export function findMarketplaceFile(root: string): string | undefined {
  for (const relative of PLUGIN_MARKETPLACE_CANDIDATES) {
    const file = path.join(root, relative)
    if (fs.existsSync(file)) return file
  }
  return undefined
}