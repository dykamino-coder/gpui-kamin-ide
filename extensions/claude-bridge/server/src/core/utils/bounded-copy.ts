// Copy of a file whose writer is not the copier (a live transcript, a CLI's
// journal): at most the bytes present when the copy starts, ending early at
// EOF. Not fs.copyFile: libuv's copyfile loops forever when its source
// shrinks during the copy (bounded-copy.md). The async form held a worker
// thread and a conversation's archive lock (SLEEP-MODE-182); the sync form
// would hold the event loop.
import fs from 'node:fs'
import fsp from 'node:fs/promises'

const CHUNK = 1024 * 1024

/** Короткая запись продвигает обе позиции. Без продвижения повтор не завершится. */
export async function writeFully(to: fsp.FileHandle, bytes: Buffer, at: number): Promise<void> {
  for (let done = 0; done < bytes.length;) {
    const { bytesWritten } = await to.write(bytes, done, bytes.length - done, at + done)
    if (!bytesWritten) throw new Error('File write made no progress')
    done += bytesWritten
  }
}

/** A regular file's copy limit; anything else fails as copyFile would. */
function sourceLimit(source: string, stat: fs.Stats, limit?: number): number {
  if (!stat.isFile())
    throw Object.assign(new Error(`EISDIR: not a regular file, copy '${source}'`), { code: 'EISDIR', path: source })
  return limit ?? stat.size
}

/** Copy `source` to `target` (created or truncated; `mode`, default 0600, also on an existing one). Copies at most
 *  `limit` bytes (default: the source's size when opened); returns how many
 *  were copied, fewer when the source shrank; `onChunk` sees them. Errors are those of open/read/
 *  write: a missing source still fails with ENOENT. */
export async function copyBounded(
  source: string,
  target: string,
  options: { limit?: number; mode?: number; onChunk?: (chunk: Buffer) => void } = {},
): Promise<number> {
  const from = await fsp.open(source, 'r')
  try {
    const limit = sourceLimit(source, await from.stat(), options.limit)
    const to = await fsp.open(target, 'w', options.mode ?? 0o600)
    try {
      await to.chmod(options.mode ?? 0o600) // an existing target keeps no wider mode
      const buf = Buffer.allocUnsafe(Math.max(1, Math.min(CHUNK, limit)))
      let pos = 0
      while (pos < limit) {
        const { bytesRead } = await from.read(buf, 0, Math.min(buf.length, limit - pos), pos)
        if (bytesRead === 0) break
        await writeFully(to, buf.subarray(0, bytesRead), pos)
        options.onChunk?.(buf.subarray(0, bytesRead))
        pos += bytesRead
      }
      return pos
    } finally {
      await to.close()
    }
  } finally {
    await from.close()
  }
}

/** The synchronous form of copyBounded, for callers already on a sync path. */
export function copyBoundedSync(
  source: string,
  target: string,
  options: { limit?: number; mode?: number } = {},
): number {
  const from = fs.openSync(source, 'r')
  try {
    const limit = sourceLimit(source, fs.fstatSync(from), options.limit)
    const to = fs.openSync(target, 'w', options.mode ?? 0o600)
    try {
      fs.fchmodSync(to, options.mode ?? 0o600)
      const buf = Buffer.allocUnsafe(Math.max(1, Math.min(CHUNK, limit)))
      let pos = 0
      while (pos < limit) {
        const bytesRead = fs.readSync(from, buf, 0, Math.min(buf.length, limit - pos), pos)
        if (bytesRead === 0) break
        for (let done = 0; done < bytesRead;) done += fs.writeSync(to, buf, done, bytesRead - done, pos + done)
        pos += bytesRead
      }
      return pos
    } finally {
      fs.closeSync(to)
    }
  } finally {
    fs.closeSync(from)
  }
}
