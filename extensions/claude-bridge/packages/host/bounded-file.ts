import { constants, type Stats } from 'node:fs'
import fs, { type FileHandle } from 'node:fs/promises'

// A path can turn into a pipe between discovery and open. O_NONBLOCK
// avoids waiting for a writer. Check isFile() on the handle before reading.
export const READ_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)
export const READ_NOFOLLOW = READ_FLAGS | (constants.O_NOFOLLOW ?? 0)

export type Revision = Pick<Stats, 'size' | 'mtimeMs' | 'ctimeMs' | 'dev' | 'ino'>

export function sameRevision(a: Revision, b: Revision): boolean {
  return a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.dev === b.dev && a.ino === b.ino
}

/** Read from byte zero without changing the descriptor's cursor. Short reads
 * are legal. Never chase a growing file beyond the caller's byte budget. */
export async function readAtMost(handle: FileHandle, limit: number, signal?: AbortSignal): Promise<Buffer> {
  signal?.throwIfAborted()
  const bytes = Buffer.allocUnsafe(limit)
  return readInto(handle, bytes, limit, 0, signal)
}

export async function readInto(
  handle: FileHandle,
  bytes: Buffer,
  limit: number,
  position: number | null,
  signal?: AbortSignal,
): Promise<Buffer> {
  if (limit > bytes.length) throw new RangeError('Read exceeds buffer capacity')
  let offset = 0
  while (offset < limit) {
    signal?.throwIfAborted()
    const length = signal ? Math.min(limit - offset, 512 * 1024) : limit - offset
    const { bytesRead } = await handle.read(bytes, offset, length, position === null ? null : position + offset)
    signal?.throwIfAborted()
    if (!bytesRead) return bytes.subarray(0, offset)
    offset += bytesRead
  }
  return limit === bytes.length ? bytes : bytes.subarray(0, limit)
}

export async function readVersion(handle: FileHandle, size: number, signal?: AbortSignal): Promise<Buffer | null> {
  const bytes = await readAtMost(handle, size, signal)
  return bytes.length === size ? bytes : null
}

/** procfs and sysfs expose streams whose stat size is not a byte count. */
export async function readVirtualFile(file: string, limit: number): Promise<Buffer> {
  const handle = await fs.open(file, READ_FLAGS)
  try {
    if (!(await handle.stat()).isFile()) throw new Error('Not a file: ' + file)
    const chunks: Buffer[] = []
    let size = 0
    while (size <= limit) {
      const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, limit + 1 - size))
      const part = await readInto(handle, buffer, buffer.length, null)
      size += part.length
      if (size > limit) break
      chunks.push(part)
      if (part.length < buffer.length) return chunks.length === 1 ? part : Buffer.concat(chunks, size)
    }
    throw new RangeError('Virtual file exceeds the Read scan limit')
  } finally {
    await handle.close()
  }
}

/** Only hand the cache bytes belonging to the revision it was asked for.
 * A regular file can be replaced by a pipe between discovery and open. */
export async function readSnapshot(file: string, stat: Stats, noFollow = false): Promise<Buffer> {
  const flags = noFollow ? READ_NOFOLLOW : READ_FLAGS
  const handle = await fs.open(file, flags)
  try {
    const current = await handle.stat()
    if (current.isFile() && sameRevision(stat, current)) {
      const bytes = await readVersion(handle, stat.size)
      if (bytes && sameRevision(stat, await handle.stat())) return bytes
    }
    throw new Error('File changed during read. Read it again.')
  } finally {
    await handle.close()
  }
}

/** Write through the checked handle. Truncate only after the final byte. */
export async function writeRange(
  handle: FileHandle,
  previousSize: number,
  { bytes, offset, size }: { bytes: Buffer; offset: number; size: number },
  progress?: (written: number) => void,
): Promise<void> {
  let written = 0
  while (written < bytes.length) {
    const { bytesWritten } = await handle.write(bytes, written, bytes.length - written, offset + written)
    if (!bytesWritten) throw new Error('Unable to finish file write')
    written += bytesWritten
    progress?.(written)
  }
  if (size < previousSize) await handle.truncate(size)
}
