import path from 'node:path'

/** Windows writes one folder in several ways. */
export const folderKey = (folder: string): string => {
  const full = path.resolve(folder)
  return process.platform === 'win32' ? full.toLowerCase() : full
}
