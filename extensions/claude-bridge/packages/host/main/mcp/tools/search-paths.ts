import path from 'node:path'

/** Display only. Keep absolute names through access checks, ordering and pagination.
 * A relative result must resolve from the session directory, even for a narrower search. */
export function searchPathDisplay(cwd?: string) {
  if (!cwd || !path.isAbsolute(cwd)) return (line: string) => line
  const base = path.normalize(cwd)
  const prefix = base.endsWith(path.sep) ? base : base + path.sep
  const windows = process.platform === 'win32'
  const folded = windows ? prefix.toLowerCase() : prefix
  return (line: string) => {
    const inside = windows
      ? line.slice(0, prefix.length).replaceAll('/', '\\').toLowerCase() === folded
      : line.startsWith(prefix)
    return inside ? line.slice(prefix.length) : line
  }
}
