import headless from '@xterm/headless'

/** Observe notifications as changes to the rendered screen, not repeated PTY
 * bytes. A resize repaint of history cannot refuse a newly delivered command.
 * Delivery and output share xterm's ordered write queue, including split CSI. */
export class CommandRefusalScreen {
  private terminal = new headless.Terminal({ cols: 120, rows: 80, scrollback: 2000, allowProposedApi: true })
  private command?: { id: string; count: number }
  private disposed = false

  constructor(
    private text: string,
    private refuse: (id: string) => void,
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
      if (this.disposed || !this.command) return
      const count = this.count()
      const command = this.command
      if (count > command.count) {
        this.command = undefined
        this.refuse(command.id)
      }
    })
  }

  private count(): number {
    const buffer = this.terminal.buffer.active
    const lines: string[] = []
    for (let n = 0; n < buffer.length; n++) lines.push(buffer.getLine(n)?.translateToString(true) ?? '')
    // Whitespace may include a terminal wrap in the middle of the notification.
    const escaped = this.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
    return [...lines.join('\n').matchAll(new RegExp(escaped, 'g'))].length
  }

  dispose(): void {
    this.disposed = true
    this.terminal.dispose()
  }
}
