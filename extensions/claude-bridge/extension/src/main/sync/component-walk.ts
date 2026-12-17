import fs from 'node:fs'
import path from 'node:path'
import { skipComponentDirectory, skippedComponent } from '@kamin/bridge-host/main/sync/component-resources'

// The limit applies to the whole tree, including nested command directories.
// Separate directory and entry batches avoid holding a worker while waiting
// for a child and avoid a promise per item on very wide installations.
const WIDTH = 16

// The server hashes the serialized upload. Completion order must not
// turn an unchanged directory into a new publication.
export function orderedFiles(files: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.keys(files).sort().map(key => [key, files[key]!]))
}

export async function walkComponentTree(
  root: string,
  recursive: boolean,
  visit: (entry: fs.Dirent, full: string) => void | Promise<void>,
): Promise<void> {
  const pending = [root]
  while (pending.length) {
    const dirs = pending.splice(-WIDTH)
    const batches = await Promise.all(dirs.map(async dir => {
      try {
        return await fs.promises.readdir(dir, { withFileTypes: true })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') skippedComponent(dir, error)
        return []
      }
    }))
    const batch = batches.length === 1 ? batches[0]! : batches.flat()
    const entries = batch.values()
    async function worker() {
      for (const entry of entries) {
        if (entry.isDirectory() && skipComponentDirectory(entry.name)) continue
        const full = path.join(entry.parentPath, entry.name)
        if (recursive && entry.isDirectory()) {
          pending.push(full)
          continue
        }
        try {
          await visit(entry, full)
        } catch (error) {
          skippedComponent(full, error)
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(WIDTH, batch.length) }, worker))
  }
}
