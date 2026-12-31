// The files of a plugin: their copy into Bridge's folder, and whether a copy
// still is what its source holds.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { EXTENSION_LEFT_OUT } from '@kamin/bridge-contracts/component-limits'
import { UNUSED_MARK } from './unused-copies'

const skip = new Set(EXTENSION_LEFT_OUT)

/** What a copy takes: linked files as regular files, never what is in a linked
 *  directory. Package managers leave links that lead nowhere. */
async function taken(dir: string): Promise<{ folders: string[]; files: string[] }> {
  const folders: string[] = []
  const files: string[] = []
  for (const entry of await fs.promises.readdir(dir, { withFileTypes: true })) {
    if (skip.has(entry.name)) continue
    if (entry.isDirectory()) folders.push(entry.name)
    else if (entry.isFile() || (entry.isSymbolicLink() && (await fs.promises.stat(path.join(dir, entry.name)).catch(() => null))?.isFile())) files.push(entry.name)
  }
  return { folders, files }
}

/** Limits in-flight copies and waits for every open file before rollback. */
export async function copyTree(source: string, destination: string, exclude?: ReadonlySet<string>): Promise<void> {
  const pending = [{ source, destination }]
  const batch: Array<{ from: string; to: string }> = []
  async function flush() {
    const results = await Promise.allSettled(batch.map(file => fs.promises.copyFile(file.from, file.to)))
    const failure = results.find(result => result.status === 'rejected')
    if (failure) throw failure.reason
    batch.length = 0
  }
  while (pending.length) {
    const dir = pending.pop()!
    if (dir.destination !== destination) await fs.promises.mkdir(dir.destination)
    const { folders, files } = await taken(dir.source)
    for (const name of folders) {
      const from = path.join(dir.source, name)
      if (!exclude?.has(from)) pending.push({ source: from, destination: path.join(dir.destination, name) })
    }
    for (const name of files) {
      const from = path.join(dir.source, name)
      if (!exclude?.has(from)) batch.push({ from, to: path.join(dir.destination, name) })
      if (batch.length === 16) await flush()
    }
  }
  if (batch.length) await flush()
}

const sameNames = (one: string[], other: string[]): boolean =>
  one.length === other.length && one.sort().join('\0') === other.sort().join('\0')

async function sameFile(one: string, other: string): Promise<boolean> {
  const [first, second] = await Promise.all([one, other].map(file => fs.promises.stat(file)))
  if (first!.size !== second!.size) return false
  const [a, b] = await Promise.all([one, other].map(file => fs.promises.readFile(file)))
  return a!.equals(b!)
}

/** Whether a new copy of `source` would hold exactly what `copy` holds. */
export async function sameTree(source: string, copy: string): Promise<boolean> {
  try {
    const pending = ['']
    while (pending.length) {
      const dir = pending.pop()!
      const [from, to] = await Promise.all([taken(path.join(source, dir)), taken(path.join(copy, dir))])
      // The host can have marked an unreferenced copy for later cleanup.
      if (!dir && !from.files.includes(UNUSED_MARK)) to.files = to.files.filter(name => name !== UNUSED_MARK)
      if (!sameNames(from.files, to.files) || !sameNames(from.folders, to.folders)) return false
      for (const name of from.files) if (!await sameFile(path.join(source, dir, name), path.join(copy, dir, name))) return false
      pending.push(...from.folders.map(name => path.join(dir, name)))
    }
    return true
  } catch {
    return false // The copy is gone or cannot be read: a new one is needed.
  }
}

/** Name the exact staged tree, independent of discovery order, registry
 *  version and timestamps. Stream resources in bounded chunks. */
export async function cacheName(staging: string): Promise<string> {
  const tree = createHash('sha256')
  const pending = ['']
  while (pending.length) {
    const dir = pending.pop()!
    const { folders, files } = await taken(path.join(staging, dir))
    tree.update(JSON.stringify([dir, folders.sort(), files.sort()]))
    for (const name of files) {
      const file = createHash('sha256')
      for await (const chunk of fs.createReadStream(path.join(staging, dir, name))) file.update(chunk)
      tree.update(file.digest())
    }
    for (const name of folders) pending.push(dir ? dir + '/' + name : name)
  }
  // Keep the previous path length for launchers on Windows. Reuse always
  // requires a full comparison, including after a collision or local edits.
  return 'cache-' + tree.digest('hex').slice(0, 36)
}
