import headless from '@xterm/headless'
import { parseInputRegions, type TerminalInputGrammar } from './terminal-input-regions'
import { type ChunkStats, chunkStats } from './chunk-stats'

export { parseInputRegions, type TerminalInputGrammar }

export { type InputSurface } from './input-surface-owner'
import { InputSurfaceOwner } from './input-surface-owner'
import { TerminalScreenRows } from './terminal-screen-rows'
import { TerminalRowDamage } from './terminal-row-damage'
import { moveRowProof } from './terminal-row-move'
import type { TerminalCursor } from './terminal-frame'
import { runtimeCounter } from '../utils/runtime-counters'

let models = 0
runtimeCounter('terminalModels', () => models)

export class TerminalInputScreen extends InputSurfaceOwner {
  private disposed = false
  private terminal = new headless.Terminal({ cols: 120, rows: 80, scrollback: 0, allowProposedApi: true })
  private rows = new TerminalScreenRows(
    this.terminal,
    () => {
      // Retained rows keep their print/erase provenance when the viewport scrolls.
      // A returning editor can span PTY packets on either side of that scroll.
      for (const proof of [this.painted, this.erased]) {
        const retained = [...proof]
        proof.clear()
        for (const row of retained) if (row > 0) proof.add(row - 1)
      }
      this.confirmed = undefined
    },
    () => this.observe(),
    (start, end, delta) => {
      moveRowProof(this.changedRows, start, end, delta)
      this.moveRows(start, end, delta)
    },
  )
  readonly changedRows = new TerminalRowDamage(
    () => this.rows.origin,
    () => this.terminal.rows,
  )
  /** Consumers of each parsed chunk; none means no work beyond the input surface. */
  private writes = new Set<(data: string) => void>()

  constructor(
    grammar: TerminalInputGrammar,
    readonly stats: ChunkStats = chunkStats(),
  ) {
    super(grammar)
    models++
    this.previous = this.rows.text.values
    // Observe erasure without consuming the sequence: xterm still renders it.
    this.terminal.parser.registerCsiHandler({ final: 'J' }, (params) => {
      const cursor = this.cursorRow()
      const mode = params[0] ?? 0
      if (mode === 2 || mode === 3) this.observe()
      const start = mode === 0 ? cursor : 0
      const end = mode === 1 ? cursor + 1 : this.terminal.rows
      for (let row = start; row < end; row++) this.erased.add(row)
      return false
    })
    this.terminal.parser.registerCsiHandler({ final: 'K' }, () => {
      this.erased.add(this.cursorRow())
      return false
    })
    for (const final of ['h', 'l']) {
      this.terminal.parser.registerCsiHandler({ prefix: '?', final }, (params) => {
        // Observe the rendered surface before it is replaced. A PTY packet
        // can contain both a complete panel and the returning editor. Buffer
        // selection supplies a render boundary, never ownership by itself.
        if (params.some((mode) => mode === 47 || mode === 1047 || mode === 1049)) this.observe()
        // Synchronized output (2026): rows written until it ends belong to one
        // frame still being painted.
        if (params.some((mode) => mode === 2026)) this.synchronizing = final === 'h'
        return false
      })
    }
    this.terminal.buffer.onBufferChange(() => {
      this.painted.clear()
      this.erased.clear()
      this.rows.invalidate()
      this.stats.screenRows += this.rows.read(this.previous, this.changedRows)
      this.changedRows.clear()
      this.confirmed = undefined
      this.publish({ ...this.facts, complete: false })
      // Fullscreen editors and panels can both use either buffer. A buffer
      // switch invalidates paint provenance; only rendered regions own input.
    })
  }

  resize(cols: number, rows: number): void {
    if (cols !== this.terminal.cols || rows !== this.terminal.rows) {
      this.terminal.resize(cols, rows)
      this.rows.invalidate()
      // The editor's rows were counted on the old viewport. Kept, they lie
      // below a console that shrank, and every later frame passed for
      // conversation text above the editor: mode, draft and panels went unseen.
      this.confirmed = undefined
      this.painted.clear()
      this.erased.clear()
    }
  }

  flush(callback: () => void): void {
    this.terminal.write('', callback)
  }

  output(data: string): void {
    this.terminal.write(data, () => {
      const sample = (this.stats.chunks++ & 63) === 0
      const start = sample ? performance.now() : 0
      this.observe()
      if (this.writes.size) for (const listener of this.writes) listener(data)
      this.changedRows.clear()
      if (sample) {
        this.stats.screenSamples++
        this.stats.handlingMs += performance.now() - start
      }
    })
  }

  /** Each chunk once parsed, with `lines`/`cursor` already describing it. */
  onWrite(listener: (data: string) => void): () => void {
    this.writes.add(listener)
    return () => this.writes.delete(listener)
  }

  get cursor(): TerminalCursor {
    return this.cursorAt
  }

  get scrollOrigin(): number {
    return this.rows.origin
  }

  /** Whether a visible row continues the line above it (soft wrap). */
  wrapped(row: number): boolean {
    return this.rows.isWrapped(row)
  }

  logicalRow(row: number): string {
    return this.wrapped(row + 1) ? (this.rows.raw[row] ?? '') : (this.previous[row] ?? '')
  }

  private cursorRow(): number {
    const buffer = this.terminal.buffer.active
    return buffer.baseY + buffer.cursorY - buffer.viewportY
  }

  private observe(): void {
    this.outputRevision++
    this.stats.screenRows += this.rows.read(this.previous, this.changedRows, this.painted)
    for (const row of this.changedRows) this.painted.add(row)
    for (const row of this.erased) this.painted.add(row)
    this.erased.clear()
    const buffer = this.terminal.buffer.active
    this.cursorAt = { row: this.cursorRow(), column: buffer.cursorX }
    this.refresh()
  }

  override dispose(): void {
    if (this.disposed) return
    this.disposed = true
    models--
    super.dispose()
    this.writes.clear()
    this.rows.dispose()
    this.terminal.dispose()
  }
}
