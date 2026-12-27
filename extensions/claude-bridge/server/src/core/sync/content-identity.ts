// Content identity of a synced settings tree. Each file's digest is kept with
// the identity of the file on disk (size, change and modification times,
// inode); a tree whose files kept their identity is fingerprinted from stat
// alone, and only a changed file is read again.
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { pluginInput, pluginRoots } from './plugin-inputs'

type FileDigest = { identity: string; digest: string; input?: { root?: string; digest: string } }
const trees = new Map<string, Map<string, FileDigest>>()
const maxFiles = 100_000
let count = 0

function remember(root: string, files: Map<string, FileDigest>) {
  forget(root)
  if (!files.size || files.size > maxFiles) return
  trees.set(root, files)
  count += files.size
  while (count > maxFiles || trees.size > 512) forget(trees.keys().next().value!)
}

export async function pluginFingerprints(root: string) {
  const inputs = crypto.createHash('sha256')
  const tree = await treeFingerprint(root, inputs, '')
  return { tree, inputs: inputs.digest('hex') }
}

/** Hash the exact bytes once. At publication the plugins are a subtree,
 *  at launch the caller walks just that subtree. */
export async function treeFingerprint(root: string, plugins?: crypto.Hash, prefix = '/plugins'): Promise<string> {
  const roots = plugins && (await pluginRoots(prefix ? root : path.dirname(root)))
  const hash = crypto.createHash('sha256')
  const previous = trees.get(root)
  const files = new Map<string, FileDigest>()
  async function walk(dir: string, parent: string): Promise<void> {
    let entries
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const relative = `${parent}/${entry.name}`
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) await walk(file, relative)
      else if (entry.isFile()) {
        const stat = await fsp.stat(file, { bigint: true })
        const identity = `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.dev}:${stat.ino}`
        let known = previous?.get(relative)
        let bytes: Buffer | undefined
        if (known?.identity !== identity) {
          bytes = await fsp.readFile(file)
          known = { identity, digest: crypto.createHash('sha256').update(bytes).digest('hex') }
        }
        hash.update(JSON.stringify([relative, known.digest]))
        if (plugins && roots && relative.startsWith(prefix + '/')) {
          const name = relative.slice(prefix.length)
          const split = name.indexOf('/', 1)
          const source = roots.get(name.slice(1, split))
          if (!known.input || known.input.root !== source) {
            const digest = pluginInput(name.slice(split + 1), source, bytes ?? (await fsp.readFile(file)), known.digest)
            known = { ...known, input: { root: source, digest } }
          }
          plugins.update(JSON.stringify([name, known.input!.digest]))
        }
        files.set(relative, known)
      }
    }
  }
  await walk(root, '')
  remember(root, files)
  return hash.digest('hex')
}

export function forget(root: string): void {
  count -= trees.get(root)?.size ?? 0
  trees.delete(root)
}

/** Atomic rename keeps relative names. The next comparison still checks
 * every on-disk identity before it trusts a digest. */
export function renamedTree(candidate: string, destination: string): void {
  const files = trees.get(candidate)
  forget(candidate)
  forget(destination)
  if (files) remember(destination, files)
}
