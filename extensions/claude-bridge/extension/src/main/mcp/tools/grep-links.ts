import fs from 'node:fs/promises'
import path from 'node:path'

function inside(root: string, file: string): boolean {
  const relative = path.relative(root, file)
  return !!relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
}

/** Only soften a complete set of missing-target diagnostics for verified
 * child links. Never downgrade a missing search root, a regex error, an
 * inaccessible file or an unrecognized diagnostic. Do not rescan the tree. */
export async function brokenSearchLinks(root: string, stderr: string, signal?: AbortSignal): Promise<number> {
  if (stderr.length > 8192) return 0
  const lines = stderr.trim().split(/\r?\n/)
  if (lines.length > 32) return 0
  for (const line of lines) {
    signal?.throwIfAborted()
    const file = /^(?:rg: )?(.+): .+ \(os error (?:2|3)\)$/.exec(line)?.[1]
    if (!file || !path.isAbsolute(file) || !inside(root, file)) return 0
    try {
      const target = path.resolve(path.dirname(file), await fs.readlink(file))
      if (!inside(root, target)) return 0
      try {
        await fs.lstat(target)
        return 0
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return 0
      }
    } catch {
      return 0
    }
  }
  signal?.throwIfAborted()
  return lines.length
}
