import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'

export function isPlainDir(p: string): boolean {
  try {
    const st = fs.lstatSync(p, { throwIfNoEntry: false })
    return !!st?.isDirectory() && !st.isSymbolicLink()
  } catch {
    return false
  }
}

export function plainFileStat(p: string): fs.Stats | undefined {
  try {
    const st = fs.lstatSync(p, { throwIfNoEntry: false })
    return st?.isFile() && !st.isSymbolicLink() ? st : undefined
  } catch {
    return undefined
  }
}

export function isPlainFile(p: string): boolean {
  return !!plainFileStat(p)
}

function inside(root: string, file: string): boolean {
  const rel = path.relative(root, file)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

/** Real path of `file` must stay under the real path of `root`. */
export async function containedIn(root: string, file: string): Promise<boolean> {
  try {
    const [r, f] = await Promise.all([fsp.realpath(root), fsp.realpath(file)])
    return inside(r, f)
  } catch {
    return false
  }
}
