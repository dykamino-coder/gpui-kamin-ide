/** Damage uses absolute rows so scrolling never walks retained damage. */
export class TerminalRowDamage implements Iterable<number> {
  private absolute = new Set<number>()

  constructor(
    private readonly origin: () => number,
    private readonly height: () => number,
  ) {}

  add(row: number): this {
    this.absolute.add(row + this.origin())
    return this
  }

  clear(): void {
    this.absolute.clear()
  }

  *[Symbol.iterator](): Iterator<number> {
    const origin = this.origin()
    const height = this.height()
    for (const absolute of this.absolute) {
      const row = absolute - origin
      if (row >= 0 && row < height) yield row
    }
  }
}
