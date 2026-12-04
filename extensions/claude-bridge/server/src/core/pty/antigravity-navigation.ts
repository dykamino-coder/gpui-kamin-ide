import headless from '@xterm/headless'
import { antigravityPromptFrame } from './antigravity-permission-mode'
import { terminalFrame } from './terminal-frame'

export type NavigationOutcome = 'applied' | 'new-conversation' | 'unchanged' | 'unconfirmed' | 'busy'
type Request = {
  id: string
  from: string
  target?: string
  opened: boolean
  deliveredAt: number
  returnedAt?: number
  closedAt?: number
  freshFrame?: boolean
  quietAt?: number
  returnedFromPicker?: boolean
  stamp?: string
  root?: boolean
  textDelivered?: boolean
  proof?: { requestId: string; from: string; to: string }
  result?: { outcome: NavigationOutcome; to: string }
}

/** A request owns a journal observation, never a selected row or a key. The
 * terminal supplies interaction boundaries only. Latch before publication so
 * a failed pointer/receipt write retries the same result. */
export class AntigravityNavigation {
  private terminal = new headless.Terminal({ cols: 120, rows: 80, scrollback: 0, allowProposedApi: true })
  private request?: Request
  private pending?: string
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
  ) {
    // The CLI enters DEC's alternate screen for its modal selection. Observe
    // transitions while parsing, including open+close in one PTY write. Text
    // in the normal history can never open or own a selection.
    this.terminal.buffer.onBufferChange((buffer) => {
      const request = this.request
      if (!request || request.result) return
      if (buffer.type === 'normal') {
        if (request.opened) {
          request.returnedFromPicker = true
          request.closedAt = Date.now()
        }
        return
      }
      request.opened = true
      request.closedAt = undefined
      request.returnedAt = undefined
      request.quietAt = undefined
      request.proof = undefined
    })
  }

  get occupied(): boolean {
    return !!this.request || this.pending !== undefined
  }

  resize(cols: number, rows: number): void {
    if (cols !== this.terminal.cols || rows !== this.terminal.rows) this.terminal.resize(cols, rows)
  }

  delivered(id: string, from: string, target?: string): void {
    // Capture the journal boundary before xterm's asynchronous parse queue.
    // Never re-arm at menu entry: the process may already have finished.
    if (this.occupied) {
      this.finish(id, 'busy', from, from, true)
      return
    }
    this.pending = id
    this.started(id, from, target)
    this.terminal.write('', () => {
      if (this.disposed) return
      this.pending = undefined
      if (this.terminal.buffer.active.type === 'alternate') {
        this.finish(id, 'busy', from, from, true)
        return
      }
      this.request = { id, from, target, opened: false, deliveredAt: Date.now() }
      // Parsing has caught up with the screen at delivery. A foreign panel
      // cannot become this request's selection.
      this.progress(id, false)
    })
  }

  output(data: string): void {
    this.terminal.write(data, () => {
      if (this.disposed) return
      this.refresh()
    })
  }

  /** Catalog recovery can complete an already rendered frame without another
   * PTY byte. Preserve its freshness boundary, never accept a pre-request frame. */
  refresh(): void {
    if (this.disposed) return
    const { lines, cursor } = terminalFrame(this.terminal)
    const frame = lines.join('\n')
    const changed = frame !== this.frame
    this.frame = frame
    const request = this.request
    if (!request || request.result) return
    request.freshFrame ||= changed || request.returnedFromPicker
    if (this.terminal.buffer.active.type !== 'normal' || !antigravityPromptFrame(lines, cursor)) {
      request.returnedAt = undefined
      request.quietAt = undefined
      return
    }
    if (request.freshFrame && (request.opened || request.target || !request.from)) {
      request.returnedAt ??= Date.now()
      request.quietAt ??= request.returnedAt
      this.progress(request.id, !!request.root && !request.textDelivered)
    }
  }

  /** The process exited its owned stream without a revert. It has no new UUID
   * until a text arrives. Retain ownership while opening only the text gate. */
  rootExited(): void {
    const request = this.request
    if (!request?.opened || this.kind !== 'rewind' || request.result || request.proof) return
    request.root = true
    if (request.returnedAt !== undefined) this.progress(request.id, !request.textDelivered)
  }

  textDelivered(): void {
    const request = this.request
    if (request?.root && !request.textDelivered && !request.result) {
      request.textDelivered = true
      request.returnedAt = Date.now()
      request.quietAt = request.returnedAt
      this.progress(request.id, false)
    }
  }

  confirm(proof: { requestId: string; from: string; to: string }): void {
    const request = this.request
    if (!request || request.result || request.id !== proof.requestId || request.from !== proof.from) return
    if (!request.opened && !request.target) return
    if (this.kind === 'resume' && (request.target ? proof.to !== request.target : proof.to === request.from)) return
    // A root proof includes the CLI's own message-delivery record. Its editor
    // can contain prefilled text which never passed through our input shadow.
    if (this.kind === 'rewind' && proof.to !== proof.from) this.textDelivered()
    request.proof = proof
  }

  /** The user can keep a picker open indefinitely. Reconciliation starts on
   * return, independently of journal quiescence. Only an owned, closed picker
   * and a drained quiet journal establish the successful no-change outcome. */
  poll(stamp: string, now = Date.now(), drained = true): void {
    const request = this.request
    if (!request) return
    if (!request.result) {
      if (request.stamp !== undefined && request.stamp !== stamp && request.returnedAt !== undefined)
        request.quietAt = now
      request.stamp = stamp
      const returned = request.returnedAt !== undefined && this.terminal.buffer.active.type === 'normal'
      if (request.proof && returned) {
        const to = request.proof.to
        request.result = { outcome: to === request.from ? 'applied' : 'new-conversation', to }
      } else {
        const interacting = this.terminal.buffer.active.type === 'alternate' || (request.root && !request.textDelivered)
        const deadline = !interacting && now - (request.closedAt ?? request.deliveredAt) >= 120_000
        const quiet = returned && drained && !request.root && now - request.quietAt! >= 5000
        if (!deadline && !quiet) return
        request.result = { outcome: quiet && request.opened ? 'unchanged' : 'unconfirmed', to: request.from }
      }
    }
    this.finish(request.id, request.result.outcome, request.from, request.result.to, request.opened)
    this.request = undefined
  }

  dispose(): void {
    this.disposed = true
    this.request = undefined
    this.pending = undefined
    this.terminal.dispose()
  }
}
