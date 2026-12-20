/** One shared object per key for as long as anything still holds it.
 *
 *  Writers of one log file and holders of one manifest must work on the same
 *  object, so the object is shared by key. It is derived from the file, so it
 *  need not outlive its last holder: the entry is weak, and a key whose object
 *  was collected is rebuilt from disk on the next request. Memory therefore
 *  follows the conversations in use, not every conversation ever touched. */
export class SharedWhileHeld<V extends object> {
  private readonly refs = new Map<string, WeakRef<V>>()
  private readonly collected = new FinalizationRegistry<string>((key) => {
    // The key may already hold a newer object: drop only a dead entry.
    if (this.refs.get(key)?.deref() === undefined) this.refs.delete(key)
  })

  get(key: string): V | undefined {
    const ref = this.refs.get(key)
    if (!ref) return undefined
    const value = ref.deref()
    if (value === undefined) this.refs.delete(key)
    return value
  }

  set(key: string, value: V): void {
    if (this.refs.get(key)?.deref() === value) return
    this.refs.set(key, new WeakRef(value))
    this.collected.register(value, key)
  }

  delete(key: string): void {
    this.refs.delete(key)
  }

  clear(): void {
    this.refs.clear()
  }

  /** Objects still held by someone. */
  live(): number {
    let count = 0
    for (const [key, ref] of this.refs) {
      if (ref.deref() === undefined) this.refs.delete(key)
      else count += 1
    }
    return count
  }
}
