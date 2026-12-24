import type headless from '@xterm/headless'
import { ViewportRows } from './viewport-rows'
import { LineIndex } from './line-index'
import { moveRowCache, moveRowProof } from './terminal-row-move'

interface DirtyRows {
  markDirty(row: number): void
  markRangeDirty(start: number, end: number): void
  markAllDirty(): void
}

/** xterm's public headless API has no dirty-row event. Keep the version-bound
 * adapter here: observe its own damage tracking, never parse VT a second time.
 * The contract test exercises print, erase, scroll, resize and buffer switches.
 * Observing markDirty separately preserves sparse cursor jumps (the public
 * refresh range would turn them into a full viewport traversal).
 */
export class TerminalScreenRows {
  readonly dirty = new Set<number>()
  private printed = new Set<number>()
  readonly text = new ViewportRows<string>()
  private index = new LineIndex(this.text.values)
  private rawRows = new ViewportRows<string>()
  readonly raw = this.rawRows.values
  private wrapRows = new ViewportRows<boolean>()
  private wrapped = this.wrapRows.values
  origin = 0
  private tracker: DirtyRows
  private original: Pick<DirtyRows, 'markDirty' | 'markRangeDirty' | 'markAllDirty'>
  private restore: (() => void)[] = []
  private range?: { start: number; end: number }
  private rotating = false

  constructor(
    private readonly terminal: headless.Terminal,
    private readonly scrolled: () => void,
    private readonly moving: () => void,
    private readonly moved: (start: number, end: number, delta: number) => void,
  ) {
    const core = terminal as unknown as {
      _core: { _inputHandler: Record<string, any> & { _dirtyRowTracker: DirtyRows } }
    }
    const handler = core._core._inputHandler
    this.tracker = handler._dirtyRowTracker
    const tracker = this.tracker
    if (![tracker.markDirty, tracker.markRangeDirty, tracker.markAllDirty].every((fn) => typeof fn === 'function'))
      throw new Error('Unsupported xterm damage tracker; update terminal-screen-rows adapter')
    this.original = {
      markDirty: tracker.markDirty,
      markRangeDirty: tracker.markRangeDirty,
      markAllDirty: tracker.markAllDirty,
    }
    tracker.markDirty = (row) => {
      this.dirty.add(row + this.origin)
      if (this.range) {
        this.range.start = Math.min(this.range.start, row + this.origin)
        this.range.end = Math.max(this.range.end, row + this.origin)
      }
      this.original.markDirty.call(tracker, row)
    }
    tracker.markRangeDirty = (start, end) => {
      if (!this.rotating)
        for (let row = Math.min(start, end); row <= Math.max(start, end); row++) this.dirty.add(row + this.origin)
      this.original.markRangeDirty.call(tracker, start, end)
    }
    tracker.markAllDirty = () => {
      this.invalidate()
      this.original.markAllDirty.call(tracker)
    }
    // These operations mark only the two ends of their damaged range. A print
    // can wrap through many rows; ED can erase rows with no subsequent print.
    for (const name of ['print', 'eraseInDisplay', 'lineFeed']) {
      const original = handler[name]
      if (typeof original !== 'function') throw new Error(`Unsupported xterm operation: ${name}`)
      handler[name] = (...args: unknown[]) => {
        const outer = this.range
        const range = (this.range = { start: Infinity, end: -1 })
        try {
          return original.apply(handler, args)
        } finally {
          for (let row = range.start; row <= range.end; row++) {
            this.dirty.add(row)
            if (name === 'print') this.printed.add(row)
          }
          this.range = outer
        }
      }
      this.restore.push(() => {
        handler[name] = original
      })
    }
    const service = handler._bufferService
    for (const [name, direction] of [
      ['insertLines', 1],
      ['deleteLines', -1],
    ] as const) {
      const original = handler[name]
      if (typeof original !== 'function') throw new Error(`Unsupported xterm operation: ${name}`)
      handler[name] = (params: { params: number[] }) => {
        // Settle edits before moving them: a partial frame must not regain proof.
        this.moving()
        const buffer = service.buffer
        const start = buffer.y
        const end = buffer.scrollBottom
        const delta = direction * Math.min(params.params[0] || 1, end - start + 1)
        const result = original.call(handler, params)
        if (start >= buffer.scrollTop && start <= end) {
          moveRowCache(this.text.values, start, end, delta, '')
          moveRowCache(this.raw, start, end, delta, '')
          moveRowCache(this.wrapped, start, end, delta, false)
          moveRowProof(this.printed, start + this.origin, end + this.origin, delta)
          for (let row = start; row <= end; row++) this.index.update(row)
          this.moved(start, end, delta)
        }
        return result
      }
      this.restore.push(() => {
        handler[name] = original
      })
    }
    const originalScroll = service.scroll
    service.scroll = (...args: unknown[]) => {
      const buffer = service.buffer
      const full = buffer.scrollTop === 0 && buffer.scrollBottom === terminal.rows - 1 && buffer.ybase === 0
      // CoreTerminal marks the entire scrolling region during this call.
      // Retained rows merely move; only the exposed row needs translation.
      this.rotating = full
      try {
        return originalScroll.apply(service, args)
      } finally {
        this.rotating = false
        if (full) {
          this.origin++
          this.text.scroll()
          this.rawRows.scroll()
          this.wrapRows.scroll()
          this.index.scroll()
          this.dirty.add(this.origin + terminal.rows - 1)
          this.scrolled()
        } else this.invalidate()
      }
    }
    this.restore.push(() => {
      service.scroll = originalScroll
    })
    this.invalidate()
  }

  invalidate(): void {
    for (let row = 0; row < this.terminal.rows; row++) this.dirty.add(row + this.origin)
  }

  isWrapped(row: number): boolean {
    return !!this.wrapped[row]
  }

  /** Updates the one cached viewport. Only actual damage translates rows. */
  read(lines: string[], changed: { add(row: number): unknown }, painted?: { add(row: number): unknown }): number {
    const buffer = this.terminal.buffer.active
    lines.length = this.terminal.rows
    this.index.resize()
    this.raw.length = lines.length
    this.wrapped.length = lines.length
    let reads = 0
    for (const absolute of this.dirty) {
      const row = absolute - this.origin
      if (row < 0 || row >= this.terminal.rows) continue
      const source = buffer.getLine(buffer.viewportY + row)
      const raw = source?.translateToString(false) ?? ''
      const line = raw.trimEnd()
      const wrapped = !!source?.isWrapped
      if (line !== lines[row] || wrapped !== this.wrapped[row]) {
        lines[row] = line
        changed.add(row)
      }
      this.raw[row] = raw
      this.wrapped[row] = wrapped
      this.index.update(row)
      reads++
    }
    this.dirty.clear()
    // Повторная печать подтверждает свежесть поверхности даже без изменения текста.
    // Инвалидация кэша при resize и перемещение курсора таким доказательством не служат.
    for (const absolute of this.printed) {
      const row = absolute - this.origin
      if (row >= 0 && row < this.terminal.rows) painted?.add(row)
    }
    this.printed.clear()
    return reads
  }

  dispose(): void {
    Object.assign(this.tracker, this.original)
    for (const restore of this.restore) restore()
    this.dirty.clear()
    this.printed.clear()
  }
}
