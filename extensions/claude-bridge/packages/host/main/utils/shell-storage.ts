import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Unix temp directories are shared across logins and container users. */
export function shellStorage(kind: 'scripts' | 'output', root = os.tmpdir()): string {
  const uid = process.getuid?.()
  const suffix = uid === undefined ? '' : '-' + uid
  return path.join(root, 'kamin-bridge-' + kind + suffix)
}

export function assertPrivateDirectory(directory: string): void {
  assertPrivateDirectoryStat(fs.lstatSync(directory))
}

export function assertPrivateDirectoryStat(stat: fs.Stats): void {
  const uid = process.getuid?.()
  if (!stat.isDirectory() || (uid !== undefined && (stat.uid !== uid || (stat.mode & 0o077) !== 0))) {
    throw new Error('Expected a private Bridge shell directory')
  }
}

export function ensurePrivateDirectory(directory: string): void {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  assertPrivateDirectory(directory)
}
