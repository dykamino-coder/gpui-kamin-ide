import { transcriptStorage, utf8Text } from './transcript-storage.js'

export class MirrorRange {
  constructor(private readonly file: string) {}
  async readRange(beforePos: number, count: number): Promise<unknown[]> {
    if (beforePos <= 0 || count <= 0) return []
    const localEnd = await this.localPosition(beforePos)
    if (localEnd === 0) return [] // nothing held before it (or no mirror file)
    // A record larger than the window (a heavy tool_result: the mirror keeps
    // whole records) leaves only its tail in it. Grow the window until it holds
    // a record or covers the file start, so an empty page always means that no
    // older record is held locally. Read errors reach the caller.
    let window = Math.max(256 * 1024, count * 4096)
    for (;;) {
      const out = await this.readRangeWindow(beforePos, count, window, localEnd)
      if (out.length > 0 || localEnd <= window) return out
      window *= 4
    }
  }
  private async readRangeWindow(beforePos: number, count: number, windowSize: number, localEnd: number): Promise<unknown[]> {
    // Sized to comfortably hold `count` records; the first (partial) line of a
    // mid-file read is dropped below.
    const window = Math.min(localEnd, windowSize)
    const start = localEnd - window
    let text: string
    const fh = await transcriptStorage().open(this.file)
    try {
      const buf = new Uint8Array(window)
      const { bytesRead } = await fh.read(buf, 0, window, start)
      text = utf8Text(buf, 0, bytesRead)
    } finally { await fh.close() }
    const lines = text.split('\n')
    if (start > 0 && lines.length) lines.shift() // partial leading line
    const out: unknown[] = []
    for (const line of lines) {
      if (!line) continue
      try {
        const r = JSON.parse(line) as { _pos?: number }
        // Only records strictly OLDER than the caller's boundary. A record with
        // no `_pos` can't be positioned, so it's skipped rather than risk a
        // duplicate or an out-of-order prepend.
        if (typeof r._pos !== 'number' || r._pos >= beforePos) continue
        out.push(r)
      } catch { /* torn line — skip */ }
    }
    // The `count` records closest to the boundary (the immediately-preceding
    // page), oldest→newest.
    return out.slice(-count)
  }
  private async localPosition(beforePos: number): Promise<number> {
    // No mirror file holds nothing; any other failure to read it is an error,
    // not an empty history.
    const fh = await transcriptStorage().open(this.file).catch((error: { code?: string }) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (!fh) return 0
    let size = 0
    try {
      const stat = await fh.stat()
      // Windows opens a directory for reading; its size 0 is not an empty history.
      if (!stat.isFile()) throw new Error(`transcript mirror is not a file: ${this.file}`)
      let low = 0
      let high = size = stat.size
      const buf = new Uint8Array(64 * 1024)
      while (low < high) {
        const mid = Math.floor((low + high) / 2)
        let rowStart = mid
        while (rowStart > low) {
          const from = Math.max(low, rowStart - buf.length)
          const read = await fh.read(buf, 0, rowStart - from, from)
          const nl = buf.subarray(0, read.bytesRead).lastIndexOf(10)
          rowStart = nl >= 0 ? from + nl + 1 : from
          if (nl >= 0) break
        }
        let at = rowStart
        let text = ''
        let found = false
        // Bound pathological records; the normal case takes one read.
        for (let n = 0; n < 256; n++) {
          const { bytesRead } = await fh.read(buf, 0, buf.length, at)
          if (!bytesRead) break
          const a = 0
          const nl = buf.subarray(0, bytesRead).indexOf(10, a)
          text += utf8Text(buf, a, nl < 0 ? bytesRead : nl)
          if (nl >= 0) {
            const row = JSON.parse(text) as { _pos?: number }
            if (typeof row._pos === 'number' && row._pos < beforePos) low = at + nl + 1
            else high = rowStart
            found = true
            break
          }
          at += bytesRead
        }
        if (!found) high = mid
      }
      return low
    } catch (error) {
      // A torn row cannot be positioned: read back from the end of the file
      // instead (readRange filters by _pos and skips torn lines).
      if (error instanceof SyntaxError) return size
      throw error
    } finally { await fh.close() }
  }
}
