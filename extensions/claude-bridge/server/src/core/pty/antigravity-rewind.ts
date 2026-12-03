import headless from '@xterm/headless'

type Selection = 'current' | 'history' | 'root'
export type RewindOutcome = 'applied' | 'new-conversation' | 'unchanged'
type Request = {
  id: string
  from: string
  opened: boolean
  selection?: Selection
  action?: Selection | 'cancel'
  closed: boolean
  proof?: { from: string; to: string }
}

/** One request owns one native picker lifecycle. Input alone never completes
 * it: the selected, opened picker must close into the native composer. History
 * selections additionally require the owned process/journal's acknowledgement. */
export class AntigravityRewind {
  private terminal = new headless.Terminal({ cols: 120, rows: 80, scrollback: 0, allowProposedApi: true })
  private request?: Request
  private picker = false
  private disposed = false

  constructor(
    private readonly waiting: (id: string, from: string) => void,
    private readonly finish: (id: string, outcome: RewindOutcome, from: string, to: string) => void,
  ) {}

  resize(cols: number, rows: number): void {
    if (cols !== this.terminal.cols || rows !== this.terminal.rows) this.terminal.resize(cols, rows)
  }

  delivered(id: string, from: string): void {
    this.terminal.write('', () => {
      // An already open foreign picker cannot acquire a later request.
      if (this.disposed) return
      if (this.picker || this.request) {
        // This delivery did not open the existing choice and cannot own it.
        this.finish(id, 'unchanged', from, from)
        return
      }
      this.request = { id, from, opened: false, closed: false }
    })
  }

  /** Called before native write, so the process log can be armed before Enter. */
  input(text: string): boolean {
    const request = this.request
    if (!request?.opened || request.closed || request.action) return false
    if (/^[\r\n]+$/.test(text) && request.selection) {
      request.action = request.selection
      return true
    }
    if (text === '\x1b' || text === '\x03') request.action = 'cancel'
    return false
  }

  output(data: string): void {
    this.terminal.write(data, () => {
      if (this.disposed) return
      const buffer = this.terminal.buffer.active
      const lines: string[] = []
      for (let n = buffer.viewportY; n < buffer.viewportY + this.terminal.rows; n++)
        lines.push(buffer.getLine(n)?.translateToString(true) ?? '')
      const title = lines.findIndex((line) => /^\s*Rewind Conversation\s*$/.test(line))
      const keyboard = lines.findIndex((line) => /Keyboard:.*Navigate.*Select.*Cancel/.test(line))
      const picker = title >= 0 && keyboard > title
      const request = this.request
      if (picker) this.picker = true
      // Native small-terminal redraws can scroll the heading off screen and
      // subsequently paint only the selected row/page. The opened lifecycle
      // survives those redraws until the native composer actually returns.
      if (picker || (this.picker && lines.some((line) => /\[\d+-\d+ of \d+ items\]/.test(line)))) {
        if (request && !request.closed) {
          request.opened = true
          const rows = picker ? lines.slice(title + 1, keyboard) : lines
          const page = /\[(\d+)-(\d+) of (\d+) items\]/.exec(rows.join('\n'))
          const selected = rows.find((line) => /^\s*>\s+/.test(line))
          // Small native terminals page one item at a time. In larger ones
          // the native > marker, rather than our key count, identifies it.
          const items = rows.filter((line) => /^\s*(?:> )?\S/.test(line) && !/^\s*(?:\[|\()/.test(line))
          const index = page
            ? page[1] === page[2]
              ? Number(page[1])
              : selected
                ? Number(page[1]) + items.indexOf(selected)
                : undefined
            : picker && selected
              ? items.indexOf(selected) + 1
              : undefined
          request.selection =
            selected?.includes('(current)') || (page && index === Number(page[3]))
              ? 'current'
              : index === 1
                ? 'root'
                : index !== undefined
                  ? 'history'
                  : undefined
        }
      } else if (this.composer(lines)) {
        this.picker = false
        if (request?.opened && !request.closed && request.action) {
          request.closed = true
          if (request.action !== 'cancel' && request.action !== 'current') this.waiting(request.id, request.from)
          this.complete()
        }
      }
    })
  }

  private composer(lines: readonly string[]): boolean {
    // Both empty and rewind-filled composers have the native horizontal rules.
    // A footer, title disappearance or alternate-buffer exit alone is not one.
    for (let n = lines.length - 2; n >= 1; n--) {
      if (/^\s*>/.test(lines[n]!) && /^\s*─{4,}\s*$/.test(lines[n - 1]!)) {
        const bottom = lines.findIndex((line, i) => i > n && /^\s*─{4,}\s*$/.test(line))
        return bottom > n && lines.slice(bottom + 1).some((line) => /\S/.test(line))
      }
    }
    return false
  }

  historyChanged(from: string): void {
    this.confirm({ from, to: from })
  }

  confirm(proof: { from: string; to: string }): void {
    const request = this.request
    if (!request?.opened || !request.action || request.from !== proof.from) return
    if (request.action === 'root' ? proof.to === proof.from : request.action !== 'history' || proof.to !== proof.from)
      return
    request.proof = proof
    this.complete()
  }

  private complete(): void {
    const request = this.request
    if (!request?.closed) return
    const unchanged = request.action === 'current' || request.action === 'cancel'
    if (!unchanged && !request.proof) return
    this.request = undefined
    this.finish(
      request.id,
      unchanged ? 'unchanged' : request.action === 'root' ? 'new-conversation' : 'applied',
      request.from,
      request.proof?.to ?? request.from,
    )
  }

  dispose(): void {
    this.disposed = true
    this.request = undefined
    this.terminal.dispose()
  }
}
