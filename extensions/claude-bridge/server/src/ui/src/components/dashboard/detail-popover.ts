// When the details of a Network check address are open. They hold long text a
// person scrolls, selects and copies, so they stay open while the pointer or
// focus is on the address or inside the details. Leaving both closes them after
// a short grace (the pointer crosses the gap between them); Escape and a blur
// out of both close them; a click pins them open until the next click.
export const DETAIL_GRACE_MS = 200

export class DetailPopover {
  private timer: ReturnType<typeof setTimeout> | undefined
  private pinned = false

  constructor(
    private readonly show: (open: boolean) => void,
    /** Whether the pointer or focus is still on the address or the details. */
    private readonly within: () => boolean,
    // Called through wrappers: a browser refuses its timers invoked with this object as `this`.
    private readonly schedule: (run: () => void, ms: number) => ReturnType<typeof setTimeout> = (run, ms) =>
      setTimeout(run, ms),
    private readonly cancel: (timer: ReturnType<typeof setTimeout> | undefined) => void = (timer) =>
      clearTimeout(timer),
  ) {}

  /** The pointer or focus entered the address or the details. */
  enter(): void {
    this.cancel(this.timer)
    this.show(true)
  }

  /** The pointer or focus left one of them; close unless it reached the other. */
  leave(): void {
    this.cancel(this.timer)
    this.timer = this.schedule(() => {
      if (!this.pinned && !this.within()) this.show(false)
    }, DETAIL_GRACE_MS)
  }

  /** Focus moved out of both. */
  blur(): void {
    this.pinned = false
    this.leave()
  }

  click(): void {
    this.pinned = !this.pinned
    this.cancel(this.timer)
    this.show(this.pinned)
  }

  escape(): void {
    this.pinned = false
    this.cancel(this.timer)
    this.show(false)
  }

  dispose(): void {
    this.cancel(this.timer)
  }
}
