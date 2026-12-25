/** Values read from the database, by key. A read that a change overtook answers
 *  its own caller and is not kept: it may hold what the change replaced. A read
 *  that failed is not kept either. */
export class ReadCache<T> {
  private readonly values = new Map<string, { value: T; until: number }>()
  private changes = 0

  constructor(private readonly keepMs = Infinity) {}

  async get(key: string, read: () => Promise<T>): Promise<T> {
    const kept = this.values.get(key)
    if (kept && kept.until > Date.now()) return kept.value
    const { changes } = this
    const value = await read()
    if (changes === this.changes) this.keep(key, value)
    return value
  }

  /** The value was changed to this one. */
  set(key: string, value: T): void {
    this.changes++
    this.keep(key, value)
  }

  /** The values, or the one of `key`, may have changed. */
  forget(key?: string): void {
    this.changes++
    if (key === undefined) this.values.clear()
    else this.values.delete(key)
  }

  private keep(key: string, value: T): void {
    this.values.set(key, { value, until: Date.now() + this.keepMs })
  }
}
