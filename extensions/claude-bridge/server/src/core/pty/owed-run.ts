/** Runs an async pass one at a time and never drops a request: a request made
 *  while a pass runs is owed one more pass after it, and the promise a caller
 *  gets settles only after a pass that started after its request. */
export class OwedRun {
  private owed = false
  private running: Promise<void> | null = null

  /** `pass` returns true when it already knows another pass is owed. */
  constructor(private readonly pass: () => Promise<boolean>) {}

  request(): Promise<void> {
    this.owed = true
    return (this.running ??= this.loop())
  }

  private async loop(): Promise<void> {
    // Let `request` store this promise before the loop can finish.
    await null
    try {
      while (this.owed) {
        this.owed = false
        if (await this.pass()) this.owed = true
      }
    } finally {
      this.running = null
    }
  }
}
