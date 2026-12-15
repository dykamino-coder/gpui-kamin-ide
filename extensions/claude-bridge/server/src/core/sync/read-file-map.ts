import fsp from 'node:fs/promises'
import path from 'node:path'

async function* files(dir: string, prefix = ''): AsyncGenerator<[string, string]> {
  let entries
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const relative = prefix + entry.name
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) yield* files(full, relative + '/')
    else if (entry.isFile()) yield [relative, full]
  }
}

/** Only status requests need the full contents of the previous snapshot. */
export async function readFileMap(baseDir: string): Promise<Record<string, string>> {
  const result: Record<string, string> = Object.create(null)
  for await (const [relative, file] of files(baseDir)) {
    try {
      result[relative] = await fsp.readFile(file, 'utf-8')
    } catch {
      // Status has always omitted unreadable files.
    }
  }
  return result
}

/** Compare one file at a time and stop on the first difference. Only open
 * paths discovered on disk, never paths supplied in the request. */
export async function fileMapEqual(baseDir: string, incoming: Record<string, string>): Promise<boolean> {
  let matched = 0
  for await (const [relative, file] of files(baseDir)) {
    if (!Object.hasOwn(incoming, relative)) return false
    try {
      if ((await fsp.readFile(file, 'utf-8')) !== incoming[relative]) return false
    } catch {
      return false
    }
    matched++
  }
  return matched === Object.keys(incoming).length
}
