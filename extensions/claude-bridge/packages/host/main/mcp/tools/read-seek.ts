import type { CachedText } from '../../utils/file-read-cache'

// Character offsets, scoped to one decoded revision. At most 4 bytes per
// 512 UTF-16 units (64 KiB across the 16 MiB source cache). Short reads
// allocate no index and only the requested prefix is scanned.
const STEP = 512
interface Index {
  starts: Uint32Array
  last: number
  total?: number
}
const indexes = new WeakMap<CachedText, Index>()

export function seekLine(source: CachedText | string, offset: number): { pos: number; line: number } {
  const text = typeof source === 'string' ? source : source.content
  let pos = 0
  let line = 0
  let index: Index | undefined
  if (typeof source !== 'string' && offset >= STEP && text.length >= STEP) {
    index = indexes.get(source)
    if (!index) {
      index = { starts: new Uint32Array(Math.floor(text.length / STEP)), last: 0 }
      indexes.set(source, index)
    }
    if (index.total !== undefined && offset >= index.total) return { pos: -1, line: index.total }
    const page = Math.min(index.last, Math.floor(offset / STEP))
    line = page * STEP
    if (page) pos = index.starts[page - 1]!
  }
  while (line < offset) {
    const nl = text.indexOf('\n', pos)
    if (nl < 0) {
      if (index) index.total = line + 1
      return { pos: -1, line: line + 1 }
    }
    pos = nl + 1
    line++
    if (index && line % STEP === 0 && line > index.last * STEP) index.starts[index.last++] = pos
  }
  return { pos, line }
}
