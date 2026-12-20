// A CLI can offload a gateway image into its own conversation artifacts. Reading
// those pixels does not grant access to the project on the server filesystem.
import fs from 'node:fs'
import path from 'node:path'
import { imageMime } from '../conversation/media'

/** Reads the start of a regular file strictly inside `root` (symlinks resolved); undefined otherwise. */
function headInside(file: unknown, root: string, length: number): { resolved: string; head: Buffer } | undefined {
  if (typeof file !== 'string' || !path.isAbsolute(file)) return undefined
  let fd: number | undefined
  try {
    const base = fs.realpathSync(root)
    const resolved = fs.realpathSync(file)
    const relative = path.relative(base, resolved)
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
      return undefined
    fd = fs.openSync(resolved, 'r')
    if (!fs.fstatSync(fd).isFile()) return undefined
    const head = Buffer.alloc(length)
    const bytes = fs.readSync(fd, head, 0, length, 0)
    return { resolved, head: head.subarray(0, bytes) }
  } catch {
    return undefined
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

export function isNativeMediaRead(file: unknown, artifactRoot: string): boolean {
  const read = headInside(file, artifactRoot, 12)
  return !!read && imageMime(read.head) !== undefined
}

/** A schema file (`<tool>.json`) or `instructions.md` that agy wrote for the
 *  gateway's on-demand tools directly in `schemaRoot`: the same tool list the
 *  gateway serves, not the server filesystem. */
export function isGatewaySchemaRead(file: unknown, schemaRoot: string): boolean {
  const read = headInside(file, schemaRoot, 0)
  if (!read) return false
  const name = path.basename(read.resolved)
  return (
    path.dirname(read.resolved) === fs.realpathSync(schemaRoot) &&
    (name.endsWith('.json') || name === 'instructions.md')
  )
}
