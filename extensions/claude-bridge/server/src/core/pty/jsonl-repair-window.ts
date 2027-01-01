// The lines of a transcript's tail for the resume repair (jsonl-repair.ts):
// read from its bytes, and written back with what the repair decided.
import { LongWork } from '../utils/long-work'

export interface Line {
  start: number
  end: number // just past LF (or EOF)
  obj: Record<string, unknown> | null
  rewritten: string | null
  drop: boolean
}

/** `null`: not one line of the window is whole. */
export async function readLines(buf: Buffer, winStart: number): Promise<Line[] | null> {
  // A window that does not start at the file start begins mid-line: skip the
  // partial first line, its bytes belong to a record we cannot see whole.
  let off = 0
  if (winStart > 0) {
    const nl = buf.indexOf(0x0a)
    if (nl === -1) return null
    off = nl + 1
  }
  const lines: Line[] = []
  const work = new LongWork()
  while (off < buf.length) {
    let nl = buf.indexOf(0x0a, off)
    const end = nl === -1 ? buf.length : nl + 1
    if (nl === -1) nl = buf.length
    const text = buf.toString('utf8', off, nl)
    if (text.trim().length > 0) {
      let obj: Record<string, unknown> | null
      try {
        const v = JSON.parse(text) as unknown
        obj = v && typeof v === 'object' ? (v as Record<string, unknown>) : null
      } catch {
        obj = null
      }
      lines.push({ start: winStart + off, end: winStart + end, obj, rewritten: null, drop: false })
    }
    off = end
    if (work.over()) await work.pause()
  }
  return lines
}

/** What replaces the bytes from `changeStart` on; an untouched line keeps its own. */
export function writeLines(lines: readonly Line[], changeStart: number, buf: Buffer, winStart: number): Buffer {
  const parts: Buffer[] = []
  for (const l of lines) {
    if (l.start < changeStart || l.drop) continue
    if (l.rewritten !== null) parts.push(Buffer.from(l.rewritten + '\n', 'utf8'))
    else {
      const raw = buf.subarray(l.start - winStart, l.end - winStart)
      parts.push(raw)
      if (raw[raw.length - 1] !== 0x0a) parts.push(Buffer.from('\n'))
    }
  }
  return Buffer.concat(parts)
}
