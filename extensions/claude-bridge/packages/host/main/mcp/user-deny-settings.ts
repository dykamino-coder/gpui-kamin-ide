import fs from 'node:fs'

interface Entry {
  stat: fs.Stats
  rules: readonly string[]
}

const files = new Map<string, Entry>()
const MAX_SETTINGS_FILES = 256

/** Recheck on every call, including settings added while a workspace is open.
 * An atomic save may preserve the previous timestamp and byte count. */
export function readDenyRulesFromFile(file: string): readonly string[] {
  const cached = files.get(file)
  try {
    const stat = fs.statSync(file, { throwIfNoEntry: false })
    if (!stat) {
      files.delete(file)
      return []
    }
    const prev = cached?.stat
    if (prev && prev.ino === stat.ino && prev.dev === stat.dev && prev.ctimeMs === stat.ctimeMs &&
        prev.mtimeMs === stat.mtimeMs && prev.size === stat.size) return cached.rules

    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { permissions?: { deny?: unknown } }
    const deny = parsed?.permissions?.deny
    const rules = Array.isArray(deny) ? deny.filter((r): r is string => typeof r === 'string' && r.trim().length > 0) : []
    files.set(file, { stat, rules })
    if (files.size > MAX_SETTINGS_FILES) files.delete(files.keys().next().value!)
    return rules
  } catch {
    // A partial write or a transient read error must not replace good rules.
    // Retry on the next call, even if the metadata has not changed.
    return cached?.rules ?? []
  }
}

export function clearUserDenyRuleCache(): void {
  files.clear()
}
