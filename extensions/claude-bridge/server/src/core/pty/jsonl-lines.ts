// ============================================================================
// Byte-oriented, cancellable JSONL line reader shared by every path that walks
// a transcript on the request/resume path (replay, sync, segment, repair).
//
// Why not `buf.toString()` per chunk + `split('\n')`: decoding each chunk on
// its own splits a multi-byte UTF-8 character that straddles the chunk edge
// into replacement characters, and byte offsets derived from the decoded text
// then drift (+N bytes per broken character). LF (0x0A) never occurs inside a
// UTF-8 multi-byte sequence, so lines are framed on raw bytes and each COMPLETE
// line is decoded once — offsets are exact and characters survive.
//
// Memory is one read chunk plus the line currently being assembled; nothing is
// accumulated across lines. The caller bounds its own batches.
//
// Cooperative scheduling: the reader yields to the event loop (`setImmediate`)
// after every `yieldEveryBytes` of consumed input, so a caller that parses each
// line stays within a few milliseconds per slice and HTTP/WS keep being served.
// ============================================================================

import fsp from 'fs/promises'

export interface JsonlLine {
  /** Decoded line text without the trailing LF (and without a trailing CR). */
  text: string
  /** Byte offset where the line starts. */
  start: number
  /** Byte offset just past the line's LF (or EOF/`end` for an unterminated line). */
  end: number
  /** False for the final line when the range ended without an LF. */
  terminated: boolean
}

export interface ReadJsonlLinesOptions {
  /** First byte to read (must be a line boundary for exact offsets). */
  start?: number
  /** Stop before this byte (default: the size seen at open time). */
  end?: number
  signal?: AbortSignal
  chunkBytes?: number
  /** A borrowed buffer valid only during this call. */
  onChunk?: (bytes: Buffer) => void
  /** Yield to the event loop after this many consumed bytes. */
  yieldEveryBytes?: number
}

const DEFAULT_CHUNK = 1024 * 1024
const DEFAULT_YIELD = 256 * 1024

/** A line spanning reusable read buffers. Copy each fragment once, then join
 * only at the line boundary, even for multi-megabyte image payloads. */
export class JsonlCarry {
  private parts: Buffer[] = []
  length = 0

  append(bytes: Buffer): void {
    if (!bytes.length) return
    this.parts.push(Buffer.from(bytes))
    this.length += bytes.length
  }

  finish(tail: Buffer): string {
    if (!this.length) return decodeLine(tail)
    this.parts.push(tail)
    const bytes = Buffer.concat(this.parts, this.length + tail.length)
    this.parts = []
    this.length = 0
    return decodeLine(bytes)
  }
}

export function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

/** Async-iterate complete JSONL lines of `filePath` in the byte range
 *  `[start, end)`. Empty lines are skipped. Throws `AbortError` once `signal`
 *  aborts: no further read, decode or callback happens after that point. */
export async function* readJsonlLines(filePath: string, opts: ReadJsonlLinesOptions = {}): AsyncGenerator<JsonlLine> {
  const chunkBytes = opts.chunkBytes ?? DEFAULT_CHUNK
  const yieldEvery = opts.yieldEveryBytes ?? DEFAULT_YIELD
  const signal = opts.signal
  signal?.throwIfAborted()
  const fd = await fsp.open(filePath, 'r')
  try {
    const end = opts.end ?? (await fd.stat()).size
    let pos = opts.start ?? 0
    // Bytes of the line currently being assembled (from a previous chunk).
    const carry = new JsonlCarry()
    let lineStart = pos
    let sinceYield = 0
    // Sized to the range: the live tail reads a few hundred bytes per pass,
    // and a fixed 1 MiB buffer per pass (per chat, per write) was pure GC load.
    const buf = Buffer.allocUnsafe(Math.max(1, Math.min(chunkBytes, end - pos)))
    while (pos < end) {
      signal?.throwIfAborted()
      const want = Math.min(buf.length, end - pos)
      const { bytesRead } = await fd.read(buf, 0, want, pos)
      signal?.throwIfAborted()
      if (bytesRead === 0) break
      opts.onChunk?.(buf.subarray(0, bytesRead))
      let from = 0
      while (from < bytesRead) {
        const nl = buf.indexOf(0x0a, from)
        if (nl === -1 || nl >= bytesRead) {
          carry.append(buf.subarray(from, bytesRead))
          break
        }
        const text = carry.finish(buf.subarray(from, nl))
        const lineEnd = pos + nl + 1
        const ls = lineStart
        lineStart = lineEnd
        from = nl + 1
        if (text.length > 0 && text.trim().length > 0) {
          yield { text, start: ls, end: lineEnd, terminated: true }
          signal?.throwIfAborted()
        }
      }
      pos += bytesRead
      sinceYield += bytesRead
      if (sinceYield >= yieldEvery) {
        sinceYield = 0
        await yieldToEventLoop()
      }
    }
    if (carry.length) {
      signal?.throwIfAborted()
      const text = carry.finish(Buffer.alloc(0))
      if (text.trim().length > 0) yield { text, start: lineStart, end: pos, terminated: false }
    }
  } finally {
    await fd.close()
  }
}

function decodeLine(bytes: Buffer): string {
  // Tolerate CRLF writers: the CR belongs to the line terminator, not the JSON.
  const n = bytes.length > 0 && bytes[bytes.length - 1] === 0x0d ? bytes.length - 1 : bytes.length
  return bytes.toString('utf8', 0, n)
}

/** Read `[start, end)` of a file into one Buffer (bounded by the caller). */
export async function readRange(file: string | fsp.FileHandle, start: number, end: number): Promise<Buffer> {
  const len = Math.max(0, end - start)
  const out = Buffer.allocUnsafe(len)
  const fd = typeof file === 'string' ? await fsp.open(file, 'r') : file
  try {
    let got = 0
    while (got < len) {
      const { bytesRead } = await fd.read(out, got, len - got, start + got)
      if (bytesRead === 0) break
      got += bytesRead
    }
    return got === len ? out : out.subarray(0, got)
  } finally {
    if (typeof file === 'string') await fd.close()
  }
}
