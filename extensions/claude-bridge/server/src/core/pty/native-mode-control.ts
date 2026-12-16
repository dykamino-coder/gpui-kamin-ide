// A requested mode is applied only when a later complete native frame reports it.
// Each Shift+Tab moves the CLI one step along its own cycle of modes; a change
// stops at the target, or once the cycle came back to where it started (the
// target is not in this CLI's cycle).
export class NativeModeControl {
  private mode?: string
  private waiting?: () => void
  private changing = false
  constructor(
    private readonly write: (key: string) => void,
    private readonly ended: AbortSignal,
  ) {}

  /** The mode the native screen shows now (undefined until it showed one). */
  get current(): string | undefined {
    return this.mode
  }

  observe(mode: string): void {
    this.mode = mode
    this.waiting?.()
  }

  /** `presses`: the most Shift+Tab steps the target may take. */
  async change(target: string, signal: AbortSignal, presses = 3): Promise<void> {
    if (this.changing) throw new Error('Another native mode change is pending.')
    this.changing = true
    const life = AbortSignal.any([signal, this.ended, AbortSignal.timeout(8_000)])
    const start = this.mode
    try {
      for (let attempt = 0; attempt < presses && this.mode !== target; attempt++) {
        if (attempt > 0 && this.mode === start) break
        life.throwIfAborted()
        const previous = this.mode
        await new Promise<void>((resolve, reject) => {
          const cleanup = () => {
            this.waiting = undefined
            life.removeEventListener('abort', abort)
          }
          const abort = () => {
            cleanup()
            reject(life.reason)
          }
          this.waiting = () => {
            if (this.mode !== previous) {
              cleanup()
              resolve()
            }
          }
          life.addEventListener('abort', abort, { once: true })
          try {
            this.write('\x1b[Z')
          } catch (error) {
            cleanup()
            reject(error)
          }
        })
      }
      if (this.mode !== target) throw new Error('The native CLI did not confirm the requested permission mode.')
    } finally {
      this.changing = false
    }
  }
}
