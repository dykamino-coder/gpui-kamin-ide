// Whether a transcript file is whole: a conversation can be resumed from it.
import fsp from 'fs/promises'
import { readRange } from './jsonl-lines'

/** A transcript is usable for resume only if it is non-empty JSONL. Checking
 *  the first and last records catches both an empty copy and a torn tail from a
 *  copy that raced a write. Only the first and the last record are read — a
 *  bounded, asynchronous probe, not a whole-file load on the event loop.
 *  `upTo`: only the file's first bytes are asked about. */
export async function looksResumable(file: string, upTo = Infinity): Promise<boolean> {
  try {
    const size = Math.min((await fsp.stat(file)).size, upTo)
    if (size === 0) return false
    const first = await firstRecord(file, size)
    const last = await lastRecord(file, size)
    if (first === null || last === null) return false
    JSON.parse(first)
    JSON.parse(last)
    return true
  } catch {
    return false
  }
}

const PROBE = 64 * 1024

const isBlank = (b: number): boolean => b === 0x0a || b === 0x0d || b === 0x20

async function firstRecord(file: string, size: number): Promise<string | null> {
  // Skip leading blank bytes, then take the first line.
  for (let pos = 0; pos < size;) {
    const chunk = await readRange(file, pos, Math.min(size, pos + PROBE))
    let i = 0
    while (i < chunk.length && isBlank(chunk[i]!)) i++
    if (i < chunk.length) return readFromOffset(file, size, pos + i)
    pos += chunk.length
  }
  return null
}

async function readFromOffset(file: string, size: number, from: number): Promise<string | null> {
  const parts: Buffer[] = []
  for (let pos = from; pos < size; pos += PROBE) {
    const chunk = await readRange(file, pos, Math.min(size, pos + PROBE))
    const nl = chunk.indexOf(0x0a)
    if (nl !== -1) {
      parts.push(chunk.subarray(0, nl))
      break
    }
    parts.push(chunk)
  }
  const text = Buffer.concat(parts).toString('utf8')
  return text.trim() ? text : null
}

async function lastRecord(file: string, size: number): Promise<string | null> {
  // Walk back from EOF until a whole non-blank record is enclosed.
  let end = size
  // Trailing newline(s) / blanks are not a record.
  for (;;) {
    const from = Math.max(0, end - PROBE)
    const chunk = await readRange(file, from, end)
    let i = chunk.length
    while (i > 0 && isBlank(chunk[i - 1]!)) i--
    if (i > 0) {
      end = from + i
      break
    }
    if (from === 0) return null
    end = from
  }
  const parts: Buffer[] = []
  for (let stop = end; stop > 0;) {
    const from = Math.max(0, stop - PROBE)
    const chunk = await readRange(file, from, stop)
    const nl = chunk.lastIndexOf(0x0a)
    if (nl !== -1) {
      parts.unshift(chunk.subarray(nl + 1))
      break
    }
    parts.unshift(chunk)
    stop = from
  }
  return Buffer.concat(parts).toString('utf8')
}
