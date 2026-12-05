import fs from 'node:fs'
import path from 'node:path'

/** Publish bounded text resources with their policy path. Never follow links. */
export async function componentResources(root: string): Promise<Record<string, { text: string; source: string }>> {
  if ((await fs.promises.lstat(root)).isSymbolicLink()) throw new Error('Component root must not be a symbolic link')
  const result: Record<string, { text: string; source: string }> = {}
  let bytes = 0
  let count = 0
  async function walk(dir: string): Promise<void> {
    for (const entry of await fs.promises.readdir(dir, { withFileTypes: true })) {
      if (++count > 2048) throw new Error('Component resource file limit exceeded')
      const source = path.join(dir, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) await walk(source)
      else if (entry.isFile()) {
        const stat = await fs.promises.stat(source)
        if (stat.size > 1024 * 1024) continue
        const buffer = await fs.promises.readFile(source)
        if (buffer.includes(0)) continue
        bytes += buffer.length
        if (bytes > 8 * 1024 * 1024) throw new Error('Component resource byte limit exceeded')
        result[path.relative(root, source).split(path.sep).join('/')] = { text: buffer.toString('utf8'), source }
      }
    }
  }
  await walk(root)
  return result
}
