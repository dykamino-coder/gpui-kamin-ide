import { READ_FLAGS, readInto, sameRevision, type Revision } from '@kamin/bridge-host/bounded-file'
// Line numbering matches split('\n'), including an empty final line.
// Explicit pages stop after the last requested line. An implicit limit
// also counts the unread tail for the continuation notice.
import type { CachedText } from '@kamin/bridge-host/main/utils/file-read-cache'
import { seekLine } from '@kamin/bridge-host/main/mcp/tools/read-seek'
import fsp from 'node:fs/promises'
import { lastStreamPage, rememberStreamPage, type LinePosition } from '@kamin/bridge-host/main/utils/file-read-cache'
import { MAX_READ_BYTES, WARN_READ_BYTES } from '@kamin/bridge-host/main/mcp/tools/fs-shared'
import { detectEncoding, looksBinary } from '@kamin/bridge-host/main/mcp/tools/text-codec'

import { READ_LINE_LENGTH as MAX_LINE_LENGTH } from '@kamin/bridge-contracts/file-tool-contract'
export { MAX_LINE_LENGTH }

/** Lower bound on the formatted size, before line numbering and UTF-8
 *  encoding. Stop collecting rows once even this cannot fit in a response. */
class ReadLines {
  readonly lines: string[] = []
  private minimum = 0

  add(line: string): void {
    const length = line.length - Number(line.endsWith('\r'))
    this.minimum += 2 + Number(this.lines.length > 0) + Math.min(length, MAX_LINE_LENGTH)
    if (this.minimum > WARN_READ_BYTES) {
      throw new RangeError('Range exceeds ' + WARN_READ_BYTES / 1024 + 'KB per read. Read fewer lines with a smaller limit, or use Grep to find the part you need.')
    }
    this.lines.push(line.slice(0, MAX_LINE_LENGTH + 2))
  }
}

export interface LineWindow {
  /** Prefixes include two extra units to distinguish truncation from CRLF. */
  lines: string[]
  /** Another line follows the window. */
  more: boolean
  /** Line count of the whole file, computed when asked (a streamed window
   *  knows it only when it was read with `countAll`). */
  total: () => number
}

/** Lines [offset, offset + limit) of `text`, found without splitting all of it. */
export function lineWindow(source: string | CachedText, offset: number, limit: number): LineWindow {
  const text = typeof source === 'string' ? source : source.content
  const start = seekLine(source, offset)
  if (start.pos < 0) return { lines: [], more: false, total: () => start.line }
  let pos = start.pos
  const window = new ReadLines()
  const { lines } = window
  while (lines.length < limit) {
    const nl = text.indexOf('\n', pos)
    if (nl < 0) {
      window.add(text.slice(pos))
      const count = offset + lines.length
      return { lines, more: false, total: () => count }
    }
    window.add(text.slice(pos, nl))
    pos = nl + 1
  }
  const rest = pos
  const shown = offset + lines.length
  return {
    lines,
    more: true,
    total: () => {
      let count = shown + 1
      for (let at = text.indexOf('\n', rest); at >= 0; at = text.indexOf('\n', at + 1)) count++
      return count
    },
  }
}

const CHUNK = 1024 * 1024
// Three bytes per UTF-16 unit is enough to distinguish truncation from a
// trailing CR. Never retain a whole minified file to show one line.
const PREFIX_BYTES = 3 * (MAX_LINE_LENGTH + 2)

function newline(bytes: Buffer, pos: number, width: number): number {
  // In UTF-16, 0x0a can also belong to another code unit. Only fall back
  // to aligned string search if the first byte match isn't actually LF.
  const i = bytes.indexOf(10, pos)
  if (width === 2 && i >= 0 && (i % 2 || bytes[i + 1] !== 0)) {
    return bytes.indexOf('\n', pos, 'utf16le')
  }
  return i
}

function skipLines(bytes: Buffer, pos: number, wanted: number, width: number): [number, number] {
  const start = pos
  let skipped = 0
  while (skipped < wanted) {
    const next = width === 1 ? bytes.indexOf(10, pos) : newline(bytes, pos, width)
    if (next < 0) return [bytes.length, skipped]
    skipped++
    pos = next + width
    // Switch only for dense rows, measuring from the current range start.
    if (skipped === 64 && pos - start < skipped * 32) {
      if (width === 1 && bytes.byteOffset % 4 === 0) {
        const words = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.length >>> 2)
        while (pos % 4 && pos < bytes.length && skipped < wanted) skipped += Number(bytes[pos++] === 10)
        let i = pos >>> 2
        // Up to four LFs per word. Finish scalar when fewer are wanted,
        // so we still stop exactly at the requested line boundary.
        while (i < words.length && skipped + 4 <= wanted) {
          // XOR turns LF into zero. Adding 127 to each low seven bits
          // sets the high bit for nonzero values without carries between
          // bytes. Exclude original high bits too, then sum the four flags.
          const x = words[i++] ^ 0x0a0a0a0a
          const mask = ~(((x & 0x7f7f7f7f) + 0x7f7f7f7f) | x) & 0x80808080
          skipped += Math.imul(mask >>> 7, 0x01010101) >>> 24
          pos += 4
        }
      }
      while (pos < bytes.length && skipped < wanted) {
        if (bytes[pos] === 10 && (width === 1 || bytes[pos + 1] === 0)) skipped++
        pos += width
      }
      break
    }
  }
  return [pos, skipped]
}

/** Decode requested prefixes only. A null result identifies a binary file. */
export async function readLineWindow(
  filePath: string,
  offset: number,
  limit: number,
  countAll: boolean,
  signal?: AbortSignal,
  expected?: Revision,
): Promise<LineWindow | null> {
  signal?.throwIfAborted()
  const file = await fsp.open(filePath, READ_FLAGS)
  try {
    const stat = await file.stat()
    if (!stat.isFile()) throw new Error('Not a file: ' + filePath)
    const verify = (current: Revision) => {
      signal?.throwIfAborted()
      if (!sameRevision(stat, current)) throw new Error('File changed during Read. Read it again.')
    }
    if (expected) verify(expected)
    const page = lastStreamPage(filePath, stat)
    let from = { line: 0, byte: 0 }
    if (page && offset >= page.start.line) from = offset >= page.next.line ? page.next : page.start
    let encoding = page?.encoding ?? 'utf8'
    let start: LinePosition | undefined
    let next: LinePosition | undefined
    const needTotal = countAll && page?.total === undefined
    const small = !needTotal && (offset - from.line + limit <= 128 ||
      (page && from.byte > 0 && offset - from.line <= 1024 && limit <= 2000))
    let buffer = Buffer.allocUnsafe(Math.min(stat.size - from.byte, small ? 65536 : CHUNK))
    const window = new ReadLines()
    const { lines } = window
    let carry: Buffer | undefined
    let used = 0
    let read = from.byte
    let index = from.line
    for (;;) {
      signal?.throwIfAborted()
      if (read === MAX_READ_BYTES && stat.size > read) {
        throw new RangeError('Range exceeds the Read scan limit. Use Bash with tail or sed for later lines.')
      }
      if (read !== from.byte && read < stat.size && buffer.length < CHUNK) buffer = Buffer.allocUnsafe(CHUNK)
      const size = Math.min(buffer.length, stat.size - read, MAX_READ_BYTES - read)
      let bytes = await readInto(file, buffer, size, read, signal)
      if (bytes.length !== size) throw new Error('File changed during Read. Read it again.')
      let pos = 0
      if (!read) {
        encoding = detectEncoding(bytes)
        if (looksBinary(bytes, encoding)) return null
        if (encoding === 'utf8bom') pos = 3
        if (encoding === 'utf16le' || encoding === 'utf16be') pos = 2
      }
      const swap = encoding === 'utf16be'
      const width = swap || encoding === 'utf16le' ? 2 : 1
      const codec = width === 2 ? 'utf16le' : 'utf8'
      const base = read
      read += size
      // Match decodeText on an incomplete final UTF-16 unit.
      if (width === 2 && size % 2) bytes = bytes.subarray(0, size - 1)
      if (swap) bytes.swap16()
      const bytesRead = bytes.length
      if (!bytesRead) {
        verify(await file.stat())
        if (index >= offset && lines.length < limit) window.add(used ? carry!.toString(codec, 0, used) : '')
        const total = index + 1
        if (start) rememberStreamPage(filePath, stat, { start, next: next ?? start, encoding, total })
        return { lines, more: !!lines.length && offset + lines.length < total, total: () => total }
      }
      if (index < offset) {
        const [position, skipped] = skipLines(bytes, pos, offset - index, width)
        index += skipped
        pos = position
      }
      if (!start && index === offset) start = { line: index, byte: base + pos }
      while (pos < bytesRead && lines.length < limit) {
        const nl = newline(bytes, pos, width)
        const end = Math.min(nl < 0 ? bytesRead : nl, pos + PREFIX_BYTES - used)
        if (nl < 0 || used) {
          carry ??= Buffer.allocUnsafe(PREFIX_BYTES)
          used += bytes.copy(carry, used, pos, end)
          if (nl >= 0) {
            window.add(carry.toString(codec, 0, used))
            used = 0
          }
        } else {
          window.add(bytes.toString(codec, pos, end))
        }
        if (nl < 0) break
        index++
        pos = nl + width
      }
      if (lines.length === limit) {
        next ??= { line: index, byte: base + pos }
        if (!needTotal) {
          verify(await file.stat())
          if (start) rememberStreamPage(filePath, stat, { start, next, encoding, total: page?.total }, bytes.subarray(pos))
          const known = page?.total ?? index + 1
          return { lines, more: true, total: () => known }
        }
        index += skipLines(bytes, pos, Infinity, width)[1]
      }
    }
  } finally {
    await file.close()
  }
}
