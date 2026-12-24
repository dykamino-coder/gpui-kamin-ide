// The one place the host names manifest files (order: contracts/plugin-manifest.ts).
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

/** Reads each existing file once. */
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

export function findPluginManifest(pluginRoot: string, read = pluginFileReader(pluginRoot)): FoundManifest | undefined {
  const choice = choosePluginManifest(read)
  return choice && { ...choice, file: path.join(pluginRoot, choice.path) }
}

export function pluginManifestObject(pluginRoot: string): Record<string, unknown> | undefined {
  const choice = findPluginManifest(pluginRoot)
  return choice && !choice.error ? choice.manifest : undefined
}

/** Async (cancellable scans). As Codex, a candidate whose folder is absent is skipped. */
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

/** Any manifest file, unread (a root `plugin.json` counts, as before). */
export function hasPluginManifest(pluginRoot: string): boolean {
  return PLUGIN_MANIFEST_CANDIDATES.some(c => fs.existsSync(path.join(pluginRoot, c.path)))
}

export function findMarketplaceFile(root: string): string | undefined {
  for (const relative of PLUGIN_MARKETPLACE_CANDIDATES) {
    const file = path.join(root, relative)
    if (fs.existsSync(file)) return file
  }
  return undefined
}