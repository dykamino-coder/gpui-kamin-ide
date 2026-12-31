// The files a folder of skills, commands or agents holds. A folder that does not
// exist holds none; one that cannot be read is an error, never an empty list.
import fs from 'node:fs'
import path from 'node:path'
import { mayHaveIcon } from '../catalog-icons/local'

export async function presentOr<T>(read: Promise<T>, missing: T): Promise<T> {
  try {
    return await read
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return missing
    throw error
  }
}

const entriesOf = (dir: string): Promise<fs.Dirent[]> =>
  presentOr(fs.promises.readdir(dir, { withFileTypes: true }), [])

/** Every `.md` below a folder, named by its path there without the extension. */
export async function commandFiles(dir: string, prefix = ''): Promise<{ name: string; path: string }[]> {
  const nested = await Promise.all(
    (await entriesOf(dir)).map((entry) => {
      const full = path.join(dir, entry.name)
      const name = prefix + entry.name.replace(/\.md$/i, '')
      if (entry.isDirectory()) return commandFiles(full, `${prefix}${entry.name}/`)
      return (entry.isFile() || entry.isSymbolicLink()) && /\.md$/i.test(entry.name) ? [{ name, path: full }] : []
    }),
  )
  return nested.flat()
}

/** The `.md` files right in a folder. */
export async function markdownFiles(dir: string): Promise<string[]> {
  return (await entriesOf(dir))
    .filter((entry) => (entry.isFile() || entry.isSymbolicLink()) && entry.name.endsWith('.md'))
    .map((entry) => path.join(dir, entry.name))
}

/** Every `SKILL.md` below a folder. */
export async function skillFilesBelow(dir: string, artwork?: Set<string>): Promise<string[]> {
  const entries = await entriesOf(dir)
  if (artwork && mayHaveIcon(entries)) artwork.add(dir)
  const nested = await Promise.all(
    entries.map((entry) => {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) return skillFilesBelow(full, artwork)
      return entry.isFile() && isSkillFile(full) ? [full] : []
    }),
  )
  return nested.flat()
}

export const isSkillFile = (file: string): boolean => path.basename(file).toLowerCase() === 'skill.md'

/** The skills of a person or a project: one folder each, often a link to it. */
export async function skillFolders(dir: string, artwork?: Set<string>): Promise<string[]> {
  const files = await Promise.all(
    (await entriesOf(dir)).map(async (folder) => {
      if (!folder.isDirectory() && !folder.isSymbolicLink()) return []
      const inside = await fs.promises.readdir(path.join(dir, folder.name), { withFileTypes: true }).catch((error) => {
        // A link to a file or to nothing is no skill; an unreadable folder still fails the list.
        if (folder.isSymbolicLink()) return []
        throw error
      })
      if (artwork && mayHaveIcon(inside)) artwork.add(path.join(dir, folder.name))
      const file = inside.find((entry) => !entry.isDirectory() && isSkillFile(entry.name))
      return file ? [path.join(dir, folder.name, file.name)] : []
    }),
  )
  return files.flat()
}
