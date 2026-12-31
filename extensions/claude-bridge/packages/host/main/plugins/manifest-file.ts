// The one place the host names manifest files (order: contracts/plugin-manifest.ts).
import fs from 'node:fs'
import path from 'node:path'
import {
  PLUGIN_MANIFEST_CANDIDATES,
  PLUGIN_MARKETPLACE_CANDIDATES,
  choosePluginManifest,
  codexPluginManifest,
  type PluginManifestChoice,
} from '@kamin/bridge-contracts/plugin-manifest'
import { readPluginJson, readPluginJsonAsync } from './json-file'

export type FoundManifest = PluginManifestChoice & { file: string }

type Manifest = Record<string, unknown>
type FileReader = (relative: string) => unknown

/** Reads each existing file once. */
export function pluginFileReader(pluginRoot: string): FileReader {
  const seen = new Map<string, unknown>()
  return relative => {
    if (!seen.has(relative)) {
      const file = path.join(pluginRoot, relative)
      seen.set(relative, fs.existsSync(file) ? readPluginJson(file) ?? undefined : undefined)
    }
    return seen.get(relative)
  }
}

export function findPluginManifest(pluginRoot: string, read = pluginFileReader(pluginRoot)): FoundManifest | undefined {
  const choice = choosePluginManifest(read)
  return choice && { ...choice, file: path.join(pluginRoot, choice.path) }
}

const list = (value: unknown): unknown[] => value === undefined ? [] : Array.isArray(value) ? value : [value]

/** The manifest Bridge reads the plugin by, with what only the one for Codex names:
 *  its servers (a name both have is the first one's) and, where the plugin has no
 *  skills for Claude, its skills. Its hooks stay apart (hook-declarations.ts). */
function completed(pluginRoot: string, read: FileReader): Manifest | undefined {
  const choice = choosePluginManifest(read)
  if (!choice || choice.error) return undefined
  const { manifest } = choice
  const codex = codexPluginManifest(read)?.manifest
  if (!codex) return manifest
  return {
    ...manifest,
    ...(codex.mcpServers === undefined ? {} : { mcpServers: [...list(codex.mcpServers), ...list(manifest.mcpServers)] }),
    ...(codex.skills === undefined || manifest.skills !== undefined || fs.existsSync(path.join(pluginRoot, 'skills')) ? {} : { skills: codex.skills }),
  }
}

export function pluginManifestObject(pluginRoot: string, read = pluginFileReader(pluginRoot)): Manifest | undefined {
  return completed(pluginRoot, read)
}

/** Данные одного обхода, включая отсутствующие файлы. */
export async function manifestFiles(pluginRoot: string) {
  const entries = await fs.promises.readdir(pluginRoot).catch(() => null)
  const names = entries && new Set(entries.map(name => name.toLowerCase()))
  const possible = (relative: string) => !names || names.has(relative.split(/[/\\]/)[0]!.toLowerCase())
  const values = new Map<string, unknown>()
  await Promise.all(PLUGIN_MANIFEST_CANDIDATES.map(async candidate => {
    if (!possible(candidate.path)) return
    const file = path.join(pluginRoot, candidate.path)
    values.set(candidate.path, await readPluginJsonAsync(file))
  }))
  return { values, possible, hasManifest: [...values.values()].some(Boolean), marketplace: PLUGIN_MARKETPLACE_CANDIDATES.some(possible) }
}

export type ManifestFiles = Awaited<ReturnType<typeof manifestFiles>>

export async function pluginManifestObjectAsync(pluginRoot: string): Promise<Manifest | undefined> {
  const { values } = await manifestFiles(pluginRoot)
  return completed(pluginRoot, relative => values.get(relative))
}

/** Any manifest file, unread (a root `plugin.json` counts, as before). */
export function hasPluginManifest(pluginRoot: string): boolean {
  return PLUGIN_MANIFEST_CANDIDATES.some(c => fs.existsSync(path.join(pluginRoot, c.path)))
}

/** The catalogues a marketplace has, the leading one first. */
export function marketplaceFiles(root: string): string[] {
  return PLUGIN_MARKETPLACE_CANDIDATES.map(relative => path.join(root, relative)).filter(file => fs.existsSync(file))
}