import headless from '@xterm/headless'

export type NavigationOutcome = 'applied' | 'new-conversation' | 'unconfirmed' | 'busy'
type Request = {
  id: string
  from: string
  target?: string
  opened: boolean
  returnedAt?: number
  root?: boolean
  textDelivered?: boolean
  proof?: { from: string; to: string }
  result?: { outcome: NavigationOutcome; to: string }
}

/** A request owns a journal observation, never a selected row or a key. The
 * terminal supplies interaction boundaries only. Latch before publication so
 * a failed pointer/receipt write retries the same result. */
export class AntigravityNavigation {
  private terminal = new headless.Terminal({ cols: 120, rows: 80, scrollback: 0, allowProposedApi: true })
  private request?: Request
  private picker = false
  private disposed = false
  private frame = ''

  constructor(
    private readonly kind: 'rewind' | 'resume',
    private readonly started: (id: string, from: string, target?: string) => void,
    private readonly finish: (
      id: string,
      outcome: NavigationOutcome,
      from: string,
      to: string,
      opened: boolean,
    ) => void,
    private readonly progress: (id: string, textAllowed: boolean) => void = () => {},
  ) {}

  get occupied(): boolean {
    return !!this.request || this.picker
  }

  resize(cols: number, rows: number): void {
    if (cols !== this.terminal.cols || rows !== this.terminal.rows) this.terminal.resize(cols, rows)
  }

  delivered(id: string, from: string, target?: string): void {
    this.terminal.write('', () => {
      if (this.disposed) return
      if (this.occupied) {
        this.finish(id, 'busy', from, from, true)
        return
      }
      this.request = { id, from, target, opened: false }
      this.started(id, from, target)
    })
  }

  output(data: string): void {
    this.terminal.write(data, () => {
      if (this.disposed) return
      const buffer = this.terminal.buffer.active
      const lines: string[] = []
      for (let n = buffer.viewportY; n < buffer.viewportY + this.terminal.rows; n++)
        lines.push(buffer.getLine(n)?.translateToString(true) ?? '')
      const frame = lines.join('\n')
      const changed = frame !== this.frame
      this.frame = frame
      const picker =
        this.kind === 'rewind'
          ? lines.some((line) => /^\s*Rewind Conversation\s*$/.test(line)) &&
            lines.some((line) => /Keyboard:.*Navigate.*Select.*Cancel/.test(line))
          : lines.some((line) => /Type to search conversations/.test(line))
      const request = this.request
      this.picker = picker
      if (!request || request.result) return
      if (picker) {
        request.opened = true
        request.returnedAt = undefined
      } else if (
        changed &&
        this.composer(lines) &&
        (request.opened || this.kind === 'resume' || /\x1b\[(?:2J|J)/.test(data))
      ) {
        // A cached composer at delivery is not a fresh return to input.
        request.returnedAt ??= Date.now()
        this.progress(request.id, !!request.root && !request.textDelivered)
      }
    })
  }

  private composer(lines: readonly string[]): boolean {
    for (let n = lines.length - 2; n >= 1; n--) {
      if (/^\s*>/.test(lines[n]!) && /^\s*─{4,}\s*$/.test(lines[n - 1]!)) {
        const bottom = lines.findIndex((line, i) => i > n && /^\s*─{4,}\s*$/.test(line))
        if (bottom > n && lines.slice(bottom + 1).some((line) => /\S/.test(line))) return true
      }
    }
    return false
  }

  /** The process exited its owned stream without a revert. It has no new UUID
   * until a text arrives. Retain ownership while opening only the text gate. */
  rootExited(): void {
    const request = this.request
    if (!request || this.kind !== 'rewind' || request.result || request.proof) return
    request.root = true
    if (request.returnedAt !== undefined) this.progress(request.id, !request.textDelivered)
  }

  textDelivered(): void {
    const request = this.request
    if (request?.root && !request.textDelivered && !request.result) {
      request.textDelivered = true
      request.returnedAt = Date.now()
      this.progress(request.id, false)
    }
  }

  confirm(proof: { from: string; to: string }): void {
    const request = this.request
    if (!request || request.result || request.from !== proof.from) return
    if (this.kind === 'resume' && (request.target ? proof.to !== request.target : proof.to === request.from)) return
    if (this.kind === 'rewind' && proof.to !== proof.from && !request.textDelivered) return
    request.proof = proof
  }

  /** Caller first drains both journals. Five seconds is a bounded Bridge
   * reconciliation, not a fabricated native success/no-change signal. */
  poll(_stamp: string, now = Date.now()): void {
    const request = this.request
    if (!request) return
    if (!request.result) {
      if (request.proof && !this.picker) {
        const to = request.proof.to
        request.result = { outcome: to === request.from ? 'applied' : 'new-conversation', to }
      } else {
        if (request.returnedAt === undefined || (request.root && !request.textDelivered)) return
        if (now - request.returnedAt < 5000) return
        request.result = { outcome: 'unconfirmed', to: request.from }
      }
    }
    this.finish(request.id, request.result.outcome, request.from, request.result.to, request.opened)
    this.request = undefined
  }

  dispose(): void {
    this.disposed = true
    this.request = undefined
    this.terminal.dispose()
  }
}
