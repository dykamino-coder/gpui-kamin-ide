import semver from 'semver'

export interface PluginDependency { id: string; version?: string }

export function pluginDependencies(manifest: any, marketplace: string): PluginDependency[] {
  if (!Array.isArray(manifest?.dependencies)) return []
  const out: PluginDependency[] = []
  const seen = new Set<string>()
  for (const raw of manifest.dependencies) {
    let name = ''
    let declaredMarketplace = ''
    let version: string | undefined
    if (typeof raw === 'string') name = raw
    else if (raw && typeof raw === 'object') {
      if (typeof raw.name === 'string') name = raw.name
      if (typeof raw.marketplace === 'string') declaredMarketplace = raw.marketplace
      if (typeof raw.version === 'string' && raw.version.trim()) version = raw.version.trim()
    }
    if (!name) continue
    const id = name.includes('@') ? name : `${name}@${declaredMarketplace || marketplace}`
    const key = JSON.stringify([id, version])
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ id, version })
  }
  return out
}

// The same requirement and reason for the card, install and Enable.
export function dependencyProblem(id: string, dependency: PluginDependency, present: boolean, installedVersion = '') {
  const depId = dependency.id
  if (!present) {
    return `Missing dependency ${depId} required by ${id}. Install it first.`
  }
  if (dependency.version) {
    if (!semver.validRange(dependency.version)) return `Invalid dependency range ${dependency.version} for ${depId}`
    if (!semver.valid(installedVersion) || !semver.satisfies(installedVersion, dependency.version, { includePrerelease: true })) {
      return `Dependency ${depId}@${installedVersion || 'unknown'} does not satisfy ${dependency.version} required by ${id}`
    }
  }
}
