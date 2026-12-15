import fs from 'node:fs'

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
