import fs, { type FileHandle } from 'node:fs/promises'
import { fstat } from 'node:fs'
import { promisify } from 'node:util'
import os from 'node:os'
import path from 'node:path'
import { readVersion, sameRevision, writeRange } from '../../../bounded-file'

interface Change {
  offset: number
  bytes: Buffer
  size: number
}

const conflict = () => new Error('File changed by someone else while writing. Left the current file in place.')

async function verify(handle: FileHandle, expected: Buffer) {
  const stat = await handle.stat()
  if (
    stat.size !== expected.length ||
    !(await readVersion(handle, stat.size))?.equals(expected) ||
    !sameRevision(stat, await handle.stat())
  )
    throw conflict()
  return stat
}

async function rescue(old: Buffer) {
  try {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-recovery-'))
    const file = path.join(dir, 'original')
    await fs.writeFile(file, old, { flag: 'wx', mode: 0o600 })
    return 'Original bytes saved at ' + file
  } catch (error) {
    return 'Could not save original bytes: ' + String(error)
  }
}

// Keep the exact counts acknowledged by the OS. A failed truncate has not
// committed a shorter file. The only bytes we can undo are confirmed writes.
export async function replaceBytes(handle: FileHandle, old: Buffer, change: Change) {
  const { bytes, offset, size } = change
  const overlap = Math.min(bytes.length, old.length - offset)
  let appended = 0
  let replaced = 0
  try {
    // Allocate growth with real writes before touching any old bytes.
    if (size > old.length)
      await writeRange(handle, old.length, { bytes: bytes.subarray(overlap), offset: old.length, size }, (n) => {
        appended = n
      })
    await writeRange(handle, old.length, { bytes: bytes.subarray(0, overlap), offset, size }, (n) => {
      replaced = n
    })
  } catch (cause) {
    try {
      const expected = Buffer.concat([old, bytes.subarray(overlap, overlap + appended)])
      expected.set(bytes.subarray(0, replaced), offset)
      await verify(handle, expected)
      if (appended) {
        await handle.truncate(old.length)
        if (replaced) await verify(handle, expected.subarray(0, old.length))
      }
      if (replaced) {
        await writeRange(handle, old.length, {
          bytes: old.subarray(offset, offset + replaced),
          offset,
          size: old.length,
        })
      }
      await verify(handle, old)
    } catch (failure) {
      throw new Error(
        `Write failed (${String(cause)}). ${String(failure)} Stop and check the file. ${await rescue(old)}`,
      )
    }
    throw new Error(`Write failed (${String(cause)}). Original bytes restored. Resolve the error and retry.`)
  }
}

export async function writeNew(file: string, handle: FileHandle, bytes: Buffer) {
  let count = 0
  try {
    if ((await handle.stat()).size !== 0) throw conflict()
    await writeRange(handle, 0, { bytes, offset: 0, size: bytes.length }, (n) => {
      count = n
    })
  } catch (cause) {
    try {
      // The initial stat itself may have failed. Query the still-open
      // descriptor independently and never infer ownership from the path.
      const verified = count ? await verify(handle, bytes.subarray(0, count)) : await promisify(fstat)(handle.fd)
      const current = await fs.lstat(file)
      if (!verified.ino || verified.size !== count || !sameRevision(current, verified)) throw conflict()
      await fs.unlink(file)
    } catch (cleanup) {
      throw new Error(
        `Creation failed (${String(cause)}). ${String(cleanup)} No file existed before creation. Check ${file}`,
      )
    }
    throw new Error(`Creation failed (${String(cause)}). Partial file removed. Resolve the error and retry.`)
  }
}
