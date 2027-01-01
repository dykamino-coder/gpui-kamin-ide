import type { TerminalInputScreen } from './terminal-input-screen'
import { PaintBoundary, type FrameComplete } from './terminal-paint'
import { ViewportRows } from './viewport-rows'
import { escapeRegex } from '@kamin/bridge-contracts/escape-regex'

/** Observe a CLI notification that refuses a delivered command ("Not enough
 * messages to compact") as a change of the session's rendered screen, not as
 * repeated PTY bytes: a resize repaint of history cannot refuse a newly
 * delivered command. It reads the session's own screen model, and only while
 * such a command is pending: delivery arms it, every outcome of that command
 * (completed, refused, cancelled, dropped, session end) disarms it. Armed, a
 * chunk costs the rows it changed; disarmed, nothing. Delivery and output
 * share the emulator's ordered write queue, including split CSI. */
export class CommandRefusalScreen {
  private command?: { id: string; count: number }
  private paint?: PaintBoundary
  private unsubscribe?: () => void
  /** Visible rows as last counted, and which of them start a matching line. */
  private startRows = new ViewportRows<boolean>()
  private originRows = new ViewportRows<number>()
  private starts = this.startRows.values
  private origins = this.originRows.values
  private scrollOrigin = 0
  private dirty = new Set<number>()
  private matches = 0
  private disposed = false
  private readonly pattern: RegExp

  constructor(
    private readonly screen: TerminalInputScreen,
    text: string | RegExp,
    private readonly refuse: (id: string) => void,
    private readonly frameEnd: string | RegExp,
    private readonly frameComplete?: FrameComplete,
  ) {
    // Some CLIs render the notification inside their prompt row. Keep the
    // whole-line match so quoted refusal text in ordinary output cannot settle it.
    this.pattern =
      typeof text === 'string'
        ? new RegExp(`^\\s*(?:[>›❯]\\s*)?${escapeRegex(text).replace(/\s+/g, '\\s+')}\\.?\\s*$`)
        : text
  }

  /** True while a delivered command waits for its outcome. */
  get armed(): boolean {
    return !!this.command
  }

  /** Watch for this command's refusal until it leaves the pending list. */
  delivered(command: { id: string; onEnd?: () => void }): void {
    let ended = false
    const previous = command.onEnd
    command.onEnd = () => {
      previous?.()
      ended = true
      if (this.command?.id === command.id) this.disarm()
    }
    this.screen.flush(() => {
      if (this.disposed || ended) return
      this.starts.length = 0
      this.origins.length = 0
      this.scrollOrigin = this.screen.scrollOrigin
      this.dirty.clear()
      this.matches = 0
      for (let row = 0; row < this.screen.lines.length; row++) this.dirty.add(row + this.scrollOrigin)
      this.command = { id: command.id, count: this.count() }
      this.paint ??= new PaintBoundary(this.frameEnd, this.frameComplete)
      this.unsubscribe ??= this.screen.onWrite((data) => this.output(data))
    })
  }

  private output(data: string): void {
    if (!this.command || !this.paint) return
    while (this.scrollOrigin < this.screen.scrollOrigin) {
      if (this.starts[0]) this.matches--
      this.startRows.scroll()
      this.originRows.scroll()
      this.scrollOrigin++
      this.dirty.add(this.scrollOrigin)
      this.dirty.add(this.scrollOrigin + this.screen.lines.length - 1)
    }
    for (const row of this.screen.changedRows) {
      this.dirty.add(row + this.scrollOrigin)
    }
    if (!this.paint.next(data, this.screen.lines, this.screen.cursor)) return
    const count = this.count()
    const command = this.command
    if (count > command.count) {
      this.disarm()
      this.refuse(command.id)
    } else command.count = count
  }

  /** Matching logical lines on the screen. Only rows that changed since the
   * last count are read again; a soft-wrapped line is read from its start. */
  private count(): number {
    const lines = this.screen.lines
    if (lines.length !== this.starts.length) {
      this.starts.length = lines.length
      this.origins.length = lines.length
      this.matches = 0
      this.starts.fill(false)
      for (let row = 0; row < lines.length; row++) this.dirty.add(row + this.scrollOrigin)
    }
    // A wrap can split or merge logical lines. Remove the old origin as well
    // as inspecting the new one; unrelated rows never enter this set.
    for (const absolute of this.dirty) {
      const old = this.origins[absolute - this.scrollOrigin]
      if (old !== undefined && old >= this.scrollOrigin) this.dirty.add(old)
    }
    const visited = new Set<number>()
    for (const absolute of this.dirty) {
      const row = absolute - this.scrollOrigin
      if (row < 0 || row >= lines.length) continue
      let start = row
      while (start > 0 && this.screen.wrapped(start)) start--
      if (visited.has(start)) continue
      visited.add(start)
      let text = this.screen.logicalRow(start)
      let end = start + 1
      while (end < lines.length && this.screen.wrapped(end)) {
        text += this.screen.logicalRow(end++)
      }
      for (let current = start; current < end; current++) {
        if (this.starts[current]) this.matches--
        this.starts[current] = false
        this.origins[current] = start + this.scrollOrigin
      }
      this.screen.stats.refusalRows += end - start
      if (this.pattern.test(text)) {
        this.starts[start] = true
        this.matches++
      }
    }
    this.dirty.clear()
    return this.matches
  }

  private disarm(): void {
    this.command = undefined
    this.paint = undefined
    this.unsubscribe?.()
    this.unsubscribe = undefined
  }

  dispose(): void {
    this.disposed = true
    this.disarm()
  }
}
