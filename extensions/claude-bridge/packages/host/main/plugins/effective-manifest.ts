// What a plugin declares: its own manifest and its marketplace entry together.
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { PluginCatalog } from './catalog'
import { findMarketplaceFile, pluginManifestObject, pluginManifestObjectAsync } from './manifest-file'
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
    try {
      const known = JSON.parse(fs.readFileSync(
        path.join(os.homedir(), '.claude', 'plugins', 'known_marketplaces.json'),
        'utf-8',
      ))
      const root = known?.[marketplace]?.installLocation
      if (typeof root === 'string') {
        const catalog = JSON.parse(fs.readFileSync(findMarketplaceFile(root) ?? '', 'utf-8'))
        const match = Array.isArray(catalog?.plugins)
          ? catalog.plugins.find((candidate: any) => candidate?.name === pluginName)
          : null
        if (match && typeof match === 'object' && !Array.isArray(match)) entry = match
      }
    } catch { /* optional marketplace declaration */ }
  }
  return mergePluginDeclarations(pluginRoot, pluginName, entry, manifest)
}

/** The skills a plugin holds: its folder of them and what it names itself. */
export function pluginSkillRefs(root: string, manifest: Record<string, unknown>): string[] {
  const defaultSkills = path.join(root, 'skills')
  const marketplaceRootSource = findMarketplaceFile(root) !== undefined
  const declared = typeof manifest.skills === 'string' ? [manifest.skills] : manifest.skills
  const skillsRefs = [
    ...(fs.existsSync(defaultSkills) && !(marketplaceRootSource && manifest.skills !== undefined) ? ['skills'] : []),
    ...(Array.isArray(declared) ? declared.filter((ref): ref is string => typeof ref === 'string') : []),
  ]
  if (skillsRefs.length === 0 && fs.existsSync(path.join(root, 'SKILL.md'))) {
    skillsRefs.push('SKILL.md')
  }
  return skillsRefs
}
