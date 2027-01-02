import { antigravityInputGrammar } from './antigravity-permission-mode'
import { TerminalInputScreen, type InputSurface } from './terminal-input-screen'

export type NavigationOutcome =
  'applied' | 'new-conversation' | 'history-cleared' | 'unchanged' | 'unconfirmed' | 'busy'
type Request = {
  id: string
  from: string
  target?: string
  opened: boolean
  deliveredAt: number
  returnedAt?: number
  revision: number
  panel: number
  quietAt?: number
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
  private readonly screen: TerminalInputScreen
  private readonly unsubscribe: () => void
  private request?: Request
  private pending?: string
  private disposed = false

  constructor(
    private readonly kind: 'rewind' | 'resume',
    private readonly started: (id: string, from: string, target?: string) => void,
    private readonly finish: (
      id: string,
      outcome: NavigationOutcome,
      from: string,
      to: string,
      opened: boolean,
    ) => unknown,
    private readonly progress: (id: string, textAllowed: boolean) => void = () => {},
    private readonly sharedScreen?: TerminalInputScreen,
  ) {
    this.screen = sharedScreen ?? new TerminalInputScreen(antigravityInputGrammar)
    this.unsubscribe = this.screen.subscribe(() => this.refresh())
  }

  get occupied(): boolean {
    return !!this.request || this.pending !== undefined
  }

  nextWake(drained: boolean): number | undefined {
    const request = this.request
    if (!request) return
    if (request.result) return Date.now() + 1000
    const deadline = request.deliveredAt + 120_000
    return drained && request.quietAt !== undefined && this.screen.current.kind !== 'panel'
      ? Math.min(deadline, request.quietAt + 5000)
      : deadline
  }

  resize(cols: number, rows: number): void {
    if (!this.sharedScreen) this.screen.resize(cols, rows)
  }

  delivered(id: string, from: string, target?: string, boundary?: InputSurface): void {
    // Capture the journal boundary before xterm's asynchronous parse queue.
    // Never re-arm at menu entry: the process may already have finished.
    if (this.occupied) {
      this.finish(id, 'busy', from, from, true)
      return
    }
    this.pending = id
    this.started(id, from, target)
    const arm = (facts: InputSurface) => {
      if (this.disposed) return
      this.pending = undefined
      if (facts.kind === 'panel') {
        this.finish(id, 'busy', from, from, true)
        return
      }
      const { revision, panel } = facts
      this.request = { id, from, target, opened: false, deliveredAt: Date.now(), revision, panel }
      this.progress(id, false)
      // Output may already contain this request's picker. Compare it to the
      // pre-transaction owner, not to an asynchronous post-delivery snapshot.
      this.refresh()
    }
    if (boundary) arm(boundary)
    else this.screen.flush(() => arm(this.screen.current))
  }

  output(data: string): void {
    if (!this.sharedScreen) this.screen.output(data)
  }

  /** Catalog recovery can complete an already rendered frame without another
   * PTY byte. Preserve its freshness boundary, never accept a pre-request frame. */
  refresh(): void {
    if (this.disposed) return
    const request = this.request
    if (!request || request.result) return
    const facts = this.screen.current
    if (facts.panel > request.panel) request.opened = true
    if (facts.kind !== 'composer') {
      // Return is an observed transition owned by this request, not the
      // current screen state. A fast subsequent turn cannot undo that fact.
      return
    }
    if (facts.revision > request.revision && (request.opened || request.target || !request.from)) {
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
    // The journal writes that record only after the old root's exit, so the
    // proof establishes the exit too: one late read of both must not wait for
    // the exit's own signal (nor for a composer frame a fast turn may hide).
    if (this.kind === 'rewind' && proof.to !== proof.from) {
      request.root = true
      this.textDelivered()
    }
    request.proof = proof
  }

  /** Every phase is bounded, including an open picker or root awaiting text.
   * Only an owned, closed picker and a drained quiet journal establish the
   * successful no-change outcome; expiry alone is never success. */
  poll(stamp: string, now = Date.now(), drained = true): void | Promise<void> {
    const request = this.request
    if (!request) return
    if (!request.result) {
      if (request.stamp !== undefined && request.stamp !== stamp && request.returnedAt !== undefined)
        request.quietAt = now
      request.stamp = stamp
      const returned = request.returnedAt !== undefined
      if (request.proof && returned) {
        const to = request.proof.to
        request.result = { outcome: to === request.from ? 'applied' : 'new-conversation', to }
      } else {
        const deadline = now - request.deliveredAt >= 120_000
        const quiet = returned && this.screen.current.kind !== 'panel' && drained && now - request.quietAt! >= 5000
        if (!deadline && !quiet) return
        request.result = {
          outcome: quiet && request.opened ? (request.root ? 'history-cleared' : 'unchanged') : 'unconfirmed',
          to: request.from,
        }
      }
    }
    const done = this.finish(request.id, request.result.outcome, request.from, request.result.to, request.opened)
    if (done instanceof Promise)
      return done.then(() => {
        if (this.request === request) this.request = undefined
      })
    this.request = undefined
  }

  dispose(): void {
    this.disposed = true
    this.request = undefined
    this.pending = undefined
    this.unsubscribe()
    if (!this.sharedScreen) this.screen.dispose()
  }
}
