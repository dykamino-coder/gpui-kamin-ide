// Content identity of a synced settings tree. Each file's digest is kept with
// the identity of the file on disk (size, change and modification times,
// inode); a tree whose files kept their identity is fingerprinted from stat
// alone, and only a changed file is read again.
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'

const files = new Map<string, { identity: string; digest: string }>()

/** One digest of the tree's relative paths and file contents. */
export async function treeFingerprint(root: string): Promise<string> {
  const hash = crypto.createHash('sha256')
  const seen = new Set<string>()
  async function walk(dir: string, prefix: string): Promise<void> {
    let entries
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = `${prefix}/${entry.name}`
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) await walk(file, relative)
      else if (entry.isFile()) {
        seen.add(file)
        const stat = await fsp.stat(file, { bigint: true })
        const identity = `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.ino}`
        let known = files.get(file)
        if (known?.identity !== identity) {
          known = {
            identity,
            digest: crypto
              .createHash('sha256')
              .update(await fsp.readFile(file))
              .digest('hex'),
          }
          files.set(file, known)
        }
        hash.update(JSON.stringify([relative, known.digest]))
      }
    }
  }
  await walk(root, '')
  forget(root, seen)
  return hash.digest('hex')
}

/** Drop what is kept for files under `root` (except `keep`). */
export function forget(root: string, keep: ReadonlySet<string> = new Set()): void {
  const prefix = root.endsWith(path.sep) ? root : root + path.sep
  for (const file of files.keys()) if (file.startsWith(prefix) && !keep.has(file)) files.delete(file)
}
