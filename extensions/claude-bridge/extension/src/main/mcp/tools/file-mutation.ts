import { readVersion, writeRange } from '@kamin/bridge-host/bounded-file'
import path from 'node:path'
import { isUtf8 } from 'node:buffer'
import type { Stats } from 'node:fs'
import fs, { type FileHandle } from 'node:fs/promises'
import { invalidateFileCache, sameRevision } from '../../utils/file-read-cache'
import { MAX_READ_BYTES } from './fs-shared'
import { EDIT_SIZE_ERROR, editText } from '@kamin/bridge-host/main/mcp/tools/edit-text'
import { decodeText, detectEncoding, encodeText, looksBinary } from '@kamin/bridge-host/main/mcp/tools/text-codec'
import { errorResult, textResult, type McpResult } from '@kamin/bridge-host/main/mcp/tool-result'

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
    // Mutate the private snapshot only and write through the last match.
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

// Never reopen by path after checking identity. Do not abandon a partial
// write on cancellation. Shorten the file only after the last byte is written.
export async function commitFileChange(
  file: string, handle: FileHandle, stat: Stats, change: Change, signal?: AbortSignal,
): Promise<void> {
  if (!sameRevision(stat, await fs.stat(file))) throw changed()
  signal?.throwIfAborted()
  try {
    await writeRange(handle, stat.size, change)
  } finally {
    invalidateFileCache(file)
  }
}

export async function createFile(file: string, text: string, signal?: AbortSignal): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  signal?.throwIfAborted()
  try {
    await fs.writeFile(file, text, { flag: 'wx' })
  } finally {
    invalidateFileCache(file)
  }
}

/** Write preserves an existing file's encoding, including an empty UTF-16 BOM. */
export async function writeContents(file: string, text: string, signal?: AbortSignal): Promise<number> {
  let handle: FileHandle
  try {
    handle = await fs.open(file, 'r+')
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
    await createFile(file, text, signal)
    return Buffer.byteLength(text)
  }
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) throw new Error('Not a file: ' + file)
    const head = await readVersion(handle, Math.min(stat.size, 3), signal)
    if (!head) throw changed()
    const bytes = encodeText(text, detectEncoding(head))
    await commitFileChange(file, handle, stat, { bytes, offset: 0, size: bytes.length }, signal)
    return bytes.length
  } finally {
    await handle.close()
  }
}

export async function editExistingFile(
  file: string, stat: Stats, before: string, after: string, all: boolean, signal?: AbortSignal,
): Promise<McpResult> {
  if (!stat.isFile()) return errorResult('Not a file: ' + file)
  signal?.throwIfAborted()
  const handle = await fs.open(file, 'r+')
  try {
    if (!sameRevision(stat, await handle.stat())) throw changed()
    const raw = await readVersion(handle, stat.size, signal)
    if (!raw) throw changed()
    signal?.throwIfAborted()
    const encoding = detectEncoding(raw)
    if (looksBinary(raw, encoding)) return errorResult('Cannot edit a binary file: ' + file)
    const utf8 = encoding === 'utf8' || encoding === 'utf8bom'
    if (utf8 ? !isUtf8(raw) : raw.length % 2 !== 0) {
      return errorResult('Invalid ' + encoding + ' content. Edit would change bytes outside the selected text.')
    }
    let change = utf8 ? literalEdit(raw, encoding === 'utf8bom' ? 3 : 0, before, after, all) : undefined
    if (!change) {
      const result = editText(decodeText(raw).text, before, after, all, utf8 ? 'utf8' : 'utf16le', MAX_READ_BYTES - raw.length)
      if ('error' in result) return errorResult(result.error)
      const bytes = encodeText(result.text, encoding)
      if (bytes.length > MAX_READ_BYTES) return errorResult(EDIT_SIZE_ERROR)
      change = { bytes, offset: 0, size: bytes.length }
    }
    await commitFileChange(file, handle, stat, change, signal)
    return textResult('The file ' + file + ' has been updated successfully.')
  } finally {
    await handle.close()
  }
}
