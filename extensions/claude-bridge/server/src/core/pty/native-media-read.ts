// A CLI can offload a gateway image into its own conversation artifacts. Reading
// those pixels does not grant access to the project on the server filesystem.
import fs from 'node:fs'
import path from 'node:path'
import { imageMime } from '../conversation/media'

export function isNativeMediaRead(file: unknown, artifactRoot: string): boolean {
  if (typeof file !== 'string' || !path.isAbsolute(file)) return false
  let fd: number | undefined
  try {
    const root = fs.realpathSync(artifactRoot)
    const resolved = fs.realpathSync(file)
    const relative = path.relative(root, resolved)
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
      return false
    fd = fs.openSync(resolved, 'r')
    if (!fs.fstatSync(fd).isFile()) return false
    const header = Buffer.alloc(12)
    const bytes = fs.readSync(fd, header, 0, header.length, 0)
    return imageMime(header.subarray(0, bytes)) !== undefined
  } catch {
    return false
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}
