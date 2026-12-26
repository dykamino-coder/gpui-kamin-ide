// Flow control for a console's output: the CLI is paused while the browser
// has not yet taken what was sent, so a fast CLI cannot grow the socket buffer
// here or the terminal's write buffer in the page without bound.

/** Output not yet taken by the page above which the CLI is paused. */
export const OUTPUT_FLOW_HIGH = 512 * 1024
/** Below this the CLI runs again. */
export const OUTPUT_FLOW_LOW = 128 * 1024

export interface OutputFlowPort {
  /** What has not left yet: bytes the socket still holds, output held back. */
  buffered(): number
  pause(): void
  resume(): void
  onWritable?(listener: () => void): () => void
}

export class OutputFlow {
  private sent = 0
  private taken = 0
  /** The page reports what its terminal has drawn (an older page does not). */
  private reports = false
  private paused = false
  private stopWatching: (() => void) | undefined

  constructor(private readonly port: OutputFlowPort) {}

  /** `length` more characters went to the socket. */
  noteSent(length: number): void {
    this.sent += length
    this.settle()
  }

  /** The page's terminal has drawn `total` characters of this console so far. */
  noteTaken(total: unknown): void {
    if (typeof total !== 'number' || !Number.isSafeInteger(total) || total <= this.taken) return
    this.reports = true
    this.taken = Math.min(total, this.sent)
    this.settle()
  }

  get isPaused(): boolean {
    return this.paused
  }

  /** Characters sent so far: the count a client's report is measured against. */
  get sentTotal(): number {
    return this.sent
  }

  dispose(): void {
    this.stopWatching?.()
    this.stopWatching = undefined
    this.paused = false
  }

  /** What the page has not taken: in the socket, or sent and not yet drawn. */
  private outstanding(): number {
    return Math.max(this.port.buffered(), this.reports ? this.sent - this.taken : 0)
  }

  /** Pauses or resumes the CLI by what has not been taken now. */
  settle(): void {
    const outstanding = this.outstanding()
    if (!this.paused && outstanding > OUTPUT_FLOW_HIGH) {
      this.paused = true
      this.port.pause()
      this.stopWatching = this.port.onWritable?.(() => this.settle())
    } else if (this.paused && outstanding <= OUTPUT_FLOW_LOW) {
      this.dispose()
      this.port.resume()
    }
  }
}
