import { READ_FLAGS } from '@kamin/bridge-host/bounded-file'
import fs from 'node:fs'
import { WalkAbort, WalkBudgetExceeded } from '@kamin/bridge-host/main/mcp/tools/local-search/walk'

/** Read a regular file and its timestamp from the same handle, or abandon the bounded walk. */
export function readWithinBudget(file: string, remaining: number, scratch?: Buffer): { bytes: Buffer; mtime: number } {
  let fd: number | undefined
  try {
    fd = fs.openSync(file, READ_FLAGS)
    const stat = fs.fstatSync(fd)
    if (!stat.isFile()) throw new WalkAbort()
    if (stat.size > remaining) throw new WalkBudgetExceeded('bytes')
    // One extra byte detects growth after fstat without chasing a growing file.
    const buffer = scratch && stat.size < scratch.length
      ? scratch.subarray(0, stat.size + 1)
      : Buffer.allocUnsafe(stat.size + 1)
    let length = 0
    while (length < buffer.length) {
      const n = fs.readSync(fd, buffer, length, buffer.length - length, null)
      if (!n) return { bytes: buffer.subarray(0, length), mtime: stat.mtimeMs }
      length += n
    }
    // Growth alone is not evidence that subsequent walks will exceed the budget.
    if (length > remaining) throw new WalkBudgetExceeded('bytes')
    throw new WalkAbort()
  } catch (error) {
    if (error instanceof WalkAbort) throw error
    throw new WalkAbort()
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}
