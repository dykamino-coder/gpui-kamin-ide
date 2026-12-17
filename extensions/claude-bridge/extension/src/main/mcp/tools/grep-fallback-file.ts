import { READ_FLAGS } from '@kamin/bridge-host/bounded-file'
import fsp, { type FileHandle } from 'node:fs/promises'
import { StringDecoder } from 'node:string_decoder'
import type { NewestFiles } from './file-order'
import { MAX_GREP_COLUMNS, MAX_READ_BYTES } from './fs-shared'
import { isLiteral } from '@kamin/bridge-host/main/mcp/tools/local-search/rg-regex'

// Only LF ends a ripgrep line. Decode across reads so a UTF-8 sequence or CRLF
// can straddle a block; retain just the unfinished line between blocks.
async function* scanBatches(
  file: FileHandle, size: number, literal: RegExp | undefined, signal?: AbortSignal, turn?: Promise<unknown>,
): AsyncGenerator<string[]> {
  const sniff = 8192
  const needle = literal && !literal.ignoreCase ? Buffer.from(literal.source) : undefined
  const chunk = needle ? 256 * 1024 : 64 * 1024
  let buffer = Buffer.allocUnsafe(Math.min(chunk, size + 1))
  let carry = 0
  const decoder = new StringDecoder('utf8')
  let pending = ''
  let total = 0
  let eof = false
  while (!eof) {
    let length = carry
    // Inspect the entire binary prefix before returning any result, even
    // when the first system read is short.
    do {
      signal?.throwIfAborted()
      // A small file can grow after stat. Expand before filling the binary prefix.
      if (length === buffer.length) {
        const grown = Buffer.allocUnsafe(chunk)
        buffer.copy(grown)
        buffer = grown
      }
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, null)
      length += bytesRead
      eof = bytesRead === 0
    } while (!eof && total === 0 && length < sniff)
    // Only the first block is prefetched. Wait before decoding or growing
    // a long line so at most one file per walk holds a large partial line.
    if (!literal && total === 0 && !eof && turn) await turn
    signal?.throwIfAborted()
    if (total === 0 && buffer.subarray(0, Math.min(sniff, length)).includes(0)) return
    total += length - carry
    if (total > MAX_READ_BYTES) throw new Error('File grew past the fallback read limit')
    // Exact UTF-8 literals cannot contain a replacement character. Skip
    // decoding misses, keeping enough bytes to cover a cross-block match.
    if (needle) {
      const block = buffer.subarray(0, length)
      const at = block.indexOf(needle)
      if (at !== -1) {
        yield [block.toString('utf8', at, at + needle.length)]
        return
      }
      carry = Math.min(needle.length - 1, length)
      buffer.copyWithin(0, length - carry, length)
      continue
    }
    const text = decoder.write(buffer.subarray(0, length)) + (eof ? decoder.end() : '')
    // A literal without line breaks only needs overlap for a split match.
    // Keep newlines in the span so adjacent lines can never form a match.
    if (literal) {
      const literalLength = literal.source.length
      const span = pending + text
      if (text) yield [span]
      pending = literalLength > 1 ? span.slice(1 - literalLength) : ''
      continue
    }
    const lines = text.split('\n')
    lines[0] = pending + lines[0]!
    pending = lines.pop()!
    if (eof && pending) lines.push(pending)
    if (lines.length) yield lines
  }
}

/** Read eligible files and stop formatting content once the page is full. */
export async function matchFile(
  regex: RegExp,
  file: string,
  outputMode: string,
  lineNumbers: boolean,
  withPath: boolean,
  limit: number,
  signal?: AbortSignal,
  rank?: { newest: NewestFiles; previous: Promise<unknown> },
): Promise<{ lines: string[]; mtime: number } | null> {
  let handle: FileHandle | undefined
  try {
    signal?.throwIfAborted()
    handle = await fsp.open(file, READ_FLAGS)
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > MAX_READ_BYTES) return null
    const lines: string[] = []
    let count = 0
    let number = 0
    const literal = outputMode === 'files_with_matches' && regex.source.length <= 4096 && isLiteral(regex)
      ? regex : undefined
    for await (const batch of scanBatches(handle, stat.size, literal, signal, rank?.previous)) {
      for (const raw of batch) {
        number++
        const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
        regex.lastIndex = 0
        if (!regex.test(line)) continue
        count++
        if (rank) {
          signal?.throwIfAborted()
          rank.newest.add(file, stat.mtimeMs)
          return null
        }
        if (outputMode === 'files_with_matches') return { lines: [file], mtime: stat.mtimeMs }
        if (outputMode === 'content') {
          const text = line.length > MAX_GREP_COLUMNS ? '[Omitted long matching line]' : line
          lines.push(`${withPath ? `${file}:` : ''}${lineNumbers ? `${number}:` : ''}${text}`)
          if (limit > 0 && lines.length === limit) return { lines, mtime: stat.mtimeMs }
        }
      }
    }
    if (!count) return null
    if (outputMode === 'count') lines.push(withPath ? `${file}:${count}` : String(count))
    return { lines, mtime: stat.mtimeMs }
  } catch {
    signal?.throwIfAborted()
    return null
  } finally {
    await handle?.close()
  }
}
