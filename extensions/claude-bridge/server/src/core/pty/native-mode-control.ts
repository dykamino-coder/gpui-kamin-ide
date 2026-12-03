// A requested mode is applied only when a later complete native frame reports it.
export class NativeModeControl {
  private mode?: string
  private waiting?: () => void
  private changing = false
  constructor(
    private readonly write: (key: string) => void,
    private readonly ended: AbortSignal,
  ) {}

  observe(mode: string): void {
    this.mode = mode
    this.waiting?.()
  }

  async change(target: string, signal: AbortSignal): Promise<void> {
    if (this.changing) throw new Error('Another native mode change is pending.')
    this.changing = true
    const life = AbortSignal.any([signal, this.ended, AbortSignal.timeout(8_000)])
    try {
      for (let attempt = 0; attempt < 3 && this.mode !== target; attempt++) {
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
