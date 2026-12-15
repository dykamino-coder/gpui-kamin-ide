import path from 'node:path'

/** Keep dependency scans opt-in when ripgrep is unavailable. */
export function requestsDependencies(globs: string[]): boolean {
  return globs.some(glob => !glob.startsWith('!') && glob.split('/').slice(0, -1).includes('node_modules'))
}

/** Grep accepts whitespace or commas between patterns. A comma inside
 * a brace alternative, character class or escape belongs to the glob. */
export function splitGlobs(glob: string): string[] {
  const out: string[] = []
  for (const part of glob.split(/\s+/)) {
    let start = 0
    let depth = 0
    let inClass = false
    for (let i = 0; i < part.length; i++) {
      const c = part[i]
      if (c === '\\') i++
      else if (inClass) inClass = c !== ']'
      else if (c === '[') inClass = true
      else if (c === '{') depth++
      else if (c === '}' && depth) depth--
      else if (c === ',' && !depth) {
        if (i > start) out.push(part.slice(start, i))
        start = i + 1
      }
    }
    if (start < part.length) out.push(part.slice(start))
  }
  return out
}

/** A literal subtree exclusion applies to descendants, not a file with the same name. */
export function excludedDirectory(pattern: string): string | undefined {
  return /^\*\*\/([\p{L}\p{M}\p{N}_.-]+)\/\*\*$/u.exec(pattern)?.[1]
}

/** Only exclusions after the last inclusion are guaranteed to win.
 * An override is relative to cwd, so don't prune an ancestor of cwd. */
export function excludedSubtrees(globs: string[]): string[] {
  if (!globs.length || process.env.RIPGREP_CONFIG_PATH) return []
  const cwdParts = process.cwd().toLowerCase().split(path.sep)
  const names: string[] = []
  for (let i = globs.length - 1; i >= 0; i--) {
    const glob = globs[i]!
    if (!glob.startsWith('!')) break
    const name = excludedDirectory(glob.slice(1))
    if (name && !cwdParts.includes(name.toLowerCase())) names.push(name)
  }
  return names.reverse()
}
