import fs from 'node:fs'
import path from 'node:path'

export class SearchFifo extends Error {
  constructor(file: string) {
    super(`Cannot search a FIFO without waiting for a writer: ${file}`)
  }
}

// Unsupported patterns bypass the local walk. Check only the explicit target
// and root rules here, without duplicating ripgrep's directory traversal.
export function checkSearchRoot(root: string): void {
  if (process.platform === 'win32') return
  try {
    const stat = fs.statSync(root, { throwIfNoEntry: false })
    if (stat?.isFIFO()) throw new SearchFifo(root)
    if (!stat?.isDirectory()) return
    for (const name of ['.ignore', '.rgignore', '.gitignore']) {
      const file = path.join(root, name)
      if (fs.statSync(file, { throwIfNoEntry: false })?.isFIFO()) throw new SearchFifo(file)
    }
  } catch (error) {
    // Leave ordinary path and permission diagnostics to the selected engine.
    if (error instanceof SearchFifo) throw error
  }
}
