// What a plugin declares: its own manifest and its marketplace entry together.
import fs from 'fs'
import path from 'path'
import { knownMarketplaces } from '../marketplace/known-store'
import type { PluginCatalog } from './catalog'
import { marketplaceFiles, pluginManifestObject, pluginManifestObjectAsync } from './manifest-file'
import { readMarketplace } from './marketplace-file'
import { PluginScan } from './scan'

const ownManifest = async (root: string) => (await pluginManifestObjectAsync(root)) ?? null

function mergeDeclaration(entryValue: unknown, manifestValue: unknown): unknown {
  if (entryValue === undefined) return manifestValue
  if (manifestValue === undefined) return entryValue
  if (entryValue && manifestValue && typeof entryValue === 'object' && typeof manifestValue === 'object'
      && !Array.isArray(entryValue) && !Array.isArray(manifestValue)) {
    return { ...(entryValue as Record<string, unknown>), ...(manifestValue as Record<string, unknown>) }
  }
  return mergeIndependentDeclaration(entryValue, manifestValue)
}

function mergeIndependentDeclaration(entryValue: unknown, manifestValue: unknown): unknown {
  if (entryValue === undefined) return manifestValue
  if (manifestValue === undefined) return entryValue
  const flatten = (value: unknown): unknown[] => Array.isArray(value) ? value : [value]
  return [...flatten(entryValue), ...flatten(manifestValue)]
}

/** Pure form of the marketplace + local manifest merge contract. Exported so
 * discovery tests can exercise it without mutating the user's Claude config. */
export function mergePluginDeclarations(
  pluginRoot: string,
  pluginName: string,
  entry: Record<string, any> | null,
  manifest: Record<string, any> | null,
): Record<string, any> {
  const effective: Record<string, any> = { ...(entry ?? {}), ...(manifest ?? {}) }

  // Only a plugin can name a file as its icon. A marketplace entry cannot.
  if (!manifest?.icon) delete effective.icon

  // These declarations are independent sources. In particular, two inline
  // hook objects must both survive even when they contain the same event key;
  // collectPluginHooks performs the event-level append later.
  for (const key of ['hooks', 'dependencies']) {
    const merged = mergeIndependentDeclaration(entry?.[key], manifest?.[key])
    if (merged !== undefined) effective[key] = merged
  }
  // Named server maps merge by key; mixed path/map declarations concatenate.
  for (const key of ['mcpServers', 'lspServers']) {
    const merged = mergeDeclaration(entry?.[key], manifest?.[key])
    if (merged !== undefined) effective[key] = merged
  }
  // These are keyed schemas/namespaces rather than replacement path fields.
  for (const key of ['userConfig', 'experimental']) {
    const merged = mergeDeclaration(entry?.[key], manifest?.[key])
    if (merged !== undefined) effective[key] = merged
  }

  if (typeof entry?.defaultEnabled === 'boolean') effective.defaultEnabled = entry.defaultEnabled
  // The marketplace entry name is the installed identity and component
  // namespace even if a bundled manifest happens to use a different name.
  effective.name = pluginName || manifest?.name || entry?.name || path.basename(pluginRoot)
  return effective
}

/** Effective plugin declaration. Plugin manifest metadata/path fields override
 * marketplace values, while declarations with independent merge semantics are
 * combined. Marketplace `defaultEnabled` is the documented exception and wins. */
export async function readEffectivePluginManifest(
  pluginRoot: string,
  pluginName: string,
  marketplace: string,
  catalog: PluginCatalog | PluginScan = new PluginScan(),
): Promise<Record<string, any>> {
  const [entry, manifest] = await Promise.all([
    marketplace === 'local' ? null : catalog.entry(pluginName, marketplace),
    catalog instanceof PluginScan ? catalog.manifest(pluginRoot, ownManifest) : ownManifest(pluginRoot),
  ])
  return mergePluginDeclarations(pluginRoot, pluginName, entry ?? null, manifest)
}

/** Synchronous counterpart for subprocess hot paths that already expose a
 * synchronous API (hook/MCP command expansion). */
export function readEffectivePluginManifestSync(
  pluginRoot: string,
  pluginName: string,
  marketplace: string,
): Record<string, any> {
  const manifest = pluginManifestObject(pluginRoot) ?? null
  let entry: Record<string, any> | null = null
  if (marketplace && marketplace !== 'local') {
    const plugins = readMarketplace(knownMarketplaces()[marketplace]?.installLocation)?.plugins ?? []
    entry = plugins.find(row => row.name === pluginName) ?? null
  }
  return mergePluginDeclarations(pluginRoot, pluginName, entry, manifest)
}

/** The skills a plugin holds: its folder of them and what it names itself. */
export async function pluginSkillRefs(root: string, manifest: Record<string, unknown>): Promise<string[]> {
  const exists = (name: string) => fs.promises.access(path.join(root, name)).then(() => true, () => false)
  const marketplaceRootSource = manifest.skills !== undefined && marketplaceFiles(root).length > 0
  const declared = typeof manifest.skills === 'string' ? [manifest.skills] : manifest.skills
  const skillsRefs = [
    ...(await exists('skills') && !marketplaceRootSource ? ['skills'] : []),
    ...(Array.isArray(declared) ? declared.filter((ref): ref is string => typeof ref === 'string') : []),
  ]
  if (skillsRefs.length === 0 && await exists('SKILL.md')) {
    skillsRefs.push('SKILL.md')
  }
  return skillsRefs
}
