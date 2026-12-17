import fs from 'node:fs'
import path from 'node:path'

export function cleanupModPaths(directory: string, socketPath: string, created: string[]): void {
  // Only paths created by this instance; never recursively remove a session directory.
  try {
    fs.unlinkSync(socketPath)
  } catch {
    /* already closed */
  }
  for (const file of created.splice(0)) {
    try {
      fs.unlinkSync(file)
    } catch {
      /* already removed */
    }
  }
  const root = path.join(directory, 'plugin')
  for (const dir of [path.join(root, 'hooks'), path.join(root, '.claude-plugin'), root]) {
    try {
      fs.rmdirSync(dir)
    } catch {
      /* not created */
    }
  }
  try {
    fs.rmdirSync(directory)
  } catch {
    /* listen failed or still closing */
  }
}
