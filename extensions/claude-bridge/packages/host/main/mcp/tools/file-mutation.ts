import { fileVersion, requireViewed, viewed, wasViewed } from './file-versions'
import type { ToolCallContext } from '../tool-context'
import { readVersion, writeRange } from '../../../bounded-file'
import path from 'node:path'
import { isUtf8 } from 'node:buffer'
import type { Stats } from 'node:fs'
import fs, { type FileHandle } from 'node:fs/promises'
import { invalidateFileCache, sameRevision } from '../../utils/file-read-cache'
import { MAX_READ_BYTES } from './fs-shared'
import { EDIT_SIZE_ERROR, editText } from './edit-text'
import { decodeText, detectEncoding, encodeText, looksBinary } from './text-codec'
import { errorResult, textResult, type McpResult } from '../tool-result'

interface Change {
  offset: number
  bytes: Buffer
  size: number
}

/** Exact, single-line UTF-8 matches need no decoding of the surrounding file.
 *  The buffer belongs to this operation only. Leave all other edits (including
 *  quote matching, line endings, deletion and ambiguity) to the text editor. */
function literalEdit(raw: Buffer, start: number, before: string, after: string, all: boolean): Change | undefined {
  if (!before || !after || before.includes('\n') || after.includes('\n')) return
  const needle = Buffer.from(before)
  const index = raw.indexOf(needle, start)
  if (index < 0) return
  const next = raw.indexOf(needle, index + needle.length)
  if (next >= 0) {
    if (!all || Buffer.byteLength(after) !== needle.length) return
    const replacement = Buffer.from(after)
    // Equal byte widths leave every subsequent match at its original offset.
    // Preserve the old bytes for rollback.
    raw = Buffer.from(raw)
    raw.set(replacement, index)
    let last = next
    if (needle.length === 1) {
      for (let i = next; i < raw.length; i++) {
        if (raw[i] !== needle[0]) continue
        raw[i] = replacement[0]!
        last = i
      }
    } else {
      for (let i = next; i >= 0; i = raw.indexOf(needle, i + needle.length)) {
        raw.set(replacement, i)
        last = i
      }
    }
    return { bytes: raw.subarray(index, last + needle.length), offset: index, size: raw.length }
  }
  const size = raw.length - needle.length + Buffer.byteLength(after)
  if (size > MAX_READ_BYTES) throw new RangeError(EDIT_SIZE_ERROR)
  const replacement = Buffer.from(after)
  // Equal width leaves the entire suffix in place. Otherwise shift the suffix
  // once, without copying or writing the unchanged prefix.
  const bytes = size === raw.length ? replacement : Buffer.concat([replacement, raw.subarray(index + needle.length)])
  return { bytes, offset: index, size }
}

const changed = () => new Error('File changed during edit. Read it again and retry.')

// Allocate growth with real writes first. Setting the length alone can
// leave a sparse hole, with the allocation failure still ahead.
async function replaceBytes(handle: FileHandle, old: Buffer, change: Change) {
  const { bytes, offset, size } = change
  const overlap = Math.min(bytes.length, old.length - offset)
  let started = false
  try {
    if (size > old.length)
      await writeRange(handle, old.length, { bytes: bytes.subarray(overlap), offset: old.length, size })
    started = true
    await writeRange(handle, old.length, { bytes: bytes.subarray(0, overlap), offset, size })
  } catch (cause) {
    try {
      if (size > old.length) await handle.truncate(old.length)
      if (started) {
        const end = size < old.length ? old.length : offset + overlap
        await writeRange(handle, old.length, { bytes: old.subarray(offset, end), offset, size: old.length })
      }
      if ((await handle.stat()).size !== old.length || !(await readVersion(handle, old.length))?.equals(old))
        throw new Error('original bytes could not be verified')
    } catch (failure) {
      throw new Error(`Write failed (${String(cause)}). Restoration could not be confirmed (${String(failure)}). Stop and check the file.`)
    }
    throw new Error(`Write failed (${String(cause)}). Original bytes restored. Resolve the error and retry.`)
  }
}

function invalidText(raw: Buffer, file: string) {
  const encoding = detectEncoding(raw)
  const remedy = ' File unchanged. Convert the encoding with a command, or delete the file first if replacing it entirely.'
  if (looksBinary(raw, encoding)) return 'Cannot edit a binary file: ' + file + remedy
  if (encoding === 'utf8' || encoding === 'utf8bom' ? !isUtf8(raw) : raw.length % 2 !== 0)
    return 'Invalid ' + encoding + ' content.' + remedy
}

// Never reopen by path after checking identity. Do not abandon a partial
// write on cancellation. Shorten the file only after the last byte is written.
export async function commitFileChange(
  file: string, handle: FileHandle, stat: Stats, raw: Buffer, change: Change, signal?: AbortSignal,
): Promise<void> {
  if (!sameRevision(stat, await fs.stat(file))) throw changed()
  signal?.throwIfAborted()
  try {
    await replaceBytes(handle, raw, change)
  } finally {
    invalidateFileCache(file)
  }
}

export async function createFile(file: string, text: string, context?: ToolCallContext): Promise<void> {
  const signal = context?.signal
  await fs.mkdir(path.dirname(file), { recursive: true })
  signal?.throwIfAborted()
  const handle = await fs.open(file, 'wx')
  try {
    const original = await handle.stat()
    try {
      await handle.writeFile(text)
    } catch (cause) {
      try {
        const current = await fs.lstat(file)
        if (!original.ino || original.dev !== current.dev || original.ino !== current.ino)
          throw new Error('path changed')
        await fs.unlink(file)
      } catch (cleanup) {
        throw new Error(`Creation failed (${String(cause)}). Check for a partial file (${String(cleanup)}).`)
      }
      throw new Error(`Creation failed (${String(cause)}). Partial file removed. Resolve the error and retry.`)
    }
    if (context?.fileOwner) viewed(context, file, fileVersion(Buffer.from(text)))
  } finally {
    invalidateFileCache(file)
    await handle.close()
  }
}

/** Write preserves an existing file's encoding, including an empty UTF-16 BOM. */
export async function writeContents(file: string, text: string, context?: ToolCallContext): Promise<number> {
  const signal = context?.signal
  let handle: FileHandle
  try {
    handle = await fs.open(file, 'r+')
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
    await createFile(file, text, context)
    return Buffer.byteLength(text)
  }
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) throw new Error('Not a file: ' + file)
    if (stat.size > MAX_READ_BYTES) throw new Error('File too large to verify. Use a targeted change instead.')
    const raw = await readVersion(handle, stat.size, signal)
    if (!raw) throw changed()
    const problem = invalidText(raw, file)
    if (problem) throw new Error(problem)
    requireViewed(context, file, raw)
    const bytes = encodeText(text, detectEncoding(raw))
    await commitFileChange(file, handle, stat, raw, { bytes, offset: 0, size: bytes.length }, signal)
    if (context?.fileOwner) viewed(context, file, fileVersion(bytes))
    return bytes.length
  } finally {
    await handle.close()
  }
}

export async function editExistingFile(
  file: string, stat: Stats, before: string, after: string, all: boolean, context?: ToolCallContext,
): Promise<McpResult> {
  const signal = context?.signal
  if (!stat.isFile()) return errorResult('Not a file: ' + file)
  signal?.throwIfAborted()
  const handle = await fs.open(file, 'r+')
  try {
    if (!sameRevision(stat, await handle.stat())) throw changed()
    const raw = await readVersion(handle, stat.size, signal)
    if (!raw) throw changed()
    signal?.throwIfAborted()
    const encoding = detectEncoding(raw)
    const problem = invalidText(raw, file)
    if (problem) return errorResult(problem)
    const utf8 = encoding === 'utf8' || encoding === 'utf8bom'
    const advance = wasViewed(context, file, raw)
    let change = utf8 ? literalEdit(raw, encoding === 'utf8bom' ? 3 : 0, before, after, all) : undefined
    if (!change) {
      const result = editText(decodeText(raw).text, before, after, all, utf8 ? 'utf8' : 'utf16le', MAX_READ_BYTES - raw.length)
      if ('error' in result) return errorResult(result.error)
      const bytes = encodeText(result.text, encoding)
      if (bytes.length > MAX_READ_BYTES) return errorResult(EDIT_SIZE_ERROR)
      change = { bytes, offset: 0, size: bytes.length }
    }
    await commitFileChange(file, handle, stat, raw, change, signal)
    if (advance) viewed(context, file, fileVersion(
      raw.subarray(0, change.offset), change.bytes, raw.subarray(change.offset + change.bytes.length, change.size),
    ))
    return textResult('The file ' + file + ' has been updated successfully.')
  } finally {
    await handle.close()
  }
}
