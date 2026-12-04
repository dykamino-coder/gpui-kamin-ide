import headless from '@xterm/headless'
import { terminalFrame, type TerminalCursor } from './terminal-frame'

/** Observe notifications as changes to the rendered screen, not repeated PTY
 * bytes. A resize repaint of history cannot refuse a newly delivered command.
 * Delivery and output share xterm's ordered write queue, including split CSI. */
export class CommandRefusalScreen {
  private terminal = new headless.Terminal({ cols: 120, rows: 80, scrollback: 2000, allowProposedApi: true })
  private command?: { id: string; count: number }
  private disposed = false
  private paintTail = ''
  private repainting = false

  constructor(
    private text: string | RegExp,
    private refuse: (id: string) => void,
    private frameEnd: string | RegExp,
    private observeFrame?: (lines: readonly string[]) => void,
    private frameComplete?: (lines: readonly string[], cursor: TerminalCursor) => boolean,
  ) {}

  resize(cols: number, rows: number): void {
    if (cols !== this.terminal.cols || rows !== this.terminal.rows) this.terminal.resize(cols, rows)
  }

  delivered(id: string): void {
    this.terminal.write('', () => {
      if (!this.disposed) this.command = { id, count: this.count() }
    })
  }

  output(data: string): void {
    this.terminal.write(data, () => {
      if (this.disposed) return
      this.paintTail += data
      // A clear is not a screen with zero notifications: the following paint
      // may arrive in any number of OS packets. Only its footer commits it.
      const clears = [...this.paintTail.matchAll(/\x1b\[(?:2J|H|1;1H)/g)]
      if (clears.length) {
        const last = clears.at(-1)!
        this.paintTail = this.paintTail.slice(last.index! + last[0].length)
        this.repainting = true
      }
      const { lines: visible, cursor } = terminalFrame(this.terminal)
      const complete = this.frameComplete?.(visible, cursor)
      if (
        this.frameComplete
          ? complete
          : typeof this.frameEnd === 'string'
            ? this.paintTail.includes(this.frameEnd)
            : this.frameEnd.test(this.paintTail)
      ) {
        this.repainting = false
        this.paintTail = ''
      }
      this.paintTail = this.paintTail.slice(-256)
      if (this.repainting) return
      if (!this.frameComplete || complete) this.observeFrame?.(visible)
      if (!this.command) return
      const count = this.count()
      const command = this.command
      if (count > command.count) {
        this.command = undefined
        this.refuse(command.id)
      } else command.count = count
    })
  }

  private count(): number {
    const buffer = this.terminal.buffer.active
    const lines: string[] = []
    for (let n = 0; n < buffer.length; n++) {
      const line = buffer.getLine(n)
      const text = line?.translateToString(true) ?? ''
      if (line?.isWrapped && lines.length) lines[lines.length - 1] += text
      else lines.push(text)
    }
    // Some CLIs render the notification inside their prompt row. Keep the
    // whole-line match so quoted refusal text in ordinary output cannot settle it.
    const pattern =
      typeof this.text === 'string'
        ? new RegExp(
            `^\\s*(?:[>›❯]\\s*)?${this.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')}\\.?\\s*$`,
          )
        : this.text
    return lines.filter((line) => pattern.test(line)).length
  }

  dispose(): void {
    this.disposed = true
    this.terminal.dispose()
  }
}
