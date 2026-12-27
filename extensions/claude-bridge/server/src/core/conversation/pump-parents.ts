// A native journal can contain rows absent from the shared log: transfer
// notes before the initial copy position, or rows beyond the line limit.
// Search only on an index miss. A normal append does no extra file reads.
import { topLevelString } from '../pty/transcript-engine'
import { readRange } from './log-lines'
import { KEEP_RAW_BYTES } from './skipped-lines'

type Known = (id: string) => string | undefined
export type ParentLookup = (id: string, known: Known) => string | undefined

const CHUNK = 256 * 1024
export const moreParents = Symbol('continue native parent search')

/** Search backwards once along the requested chain. Keep at most a line
 * head across chunks, including when the pump skipped a huge attachment.
 * The descriptor belongs to the current pass only. */
class Search {
  private carry: Buffer = Buffer.alloc(0)
  constructor(
    private pos: number,
    private wanted: string,
  ) {}

  run(fd: number, known: Known, deadline: number): string | undefined {
    while (this.pos > 0) {
      const start = Math.max(0, this.pos - CHUNK)
      const block = readRange(fd, start, this.pos)
      if (block.length !== this.pos - start) throw new Error('Native transcript changed during parent lookup')
      this.pos = start
      const bytes = this.carry.length ? Buffer.concat([block, this.carry]) : block
      let end = bytes.length
      while (end > 0) {
        const nl = bytes.lastIndexOf(10, end - 1)
        if (nl < 0 && start > 0) break
        const head = bytes.subarray(nl + 1, Math.min(end, nl + 1 + KEEP_RAW_BYTES))
        if (head.includes(this.wanted)) {
          const text = head.toString('utf8')
          if (topLevelString(text, 'uuid') === this.wanted) {
            const parent = topLevelString(text, 'parentUuid')
            if (!parent) return undefined
            const source = known(parent)
            if (source) return source
            this.wanted = parent
          }
        }
        end = nl
      }
      this.carry = bytes.subarray(0, Math.max(0, Math.min(end, KEEP_RAW_BYTES)))
      if (start && performance.now() >= deadline) throw moreParents
    }
    return undefined
  }
}

/** Only an uncommitted batch can resume work. Reuse completed lookups on
 * the next pass without retaining the batch or an open native descriptor. */
export class PumpParents {
  private readonly results = new Map<string, string | undefined>()
  private pending?: { id: string; search: Search }

  lookup(fd: number, end: number, limited: boolean): ParentLookup {
    const deadline = limited ? performance.now() + 12 : Infinity
    return (id, known) => {
      if (this.results.has(id)) return this.results.get(id)
      if (this.pending?.id !== id) this.pending = { id, search: new Search(end, id) }
      const source = this.pending.search.run(fd, known, deadline)
      this.results.set(id, source)
      this.pending = undefined
      return source
    }
  }

  clear() {
    this.results.clear()
    this.pending = undefined
  }
}
