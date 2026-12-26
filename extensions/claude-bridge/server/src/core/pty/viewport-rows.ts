/** Array-compatible viewport storage. A full-screen scroll moves the origin,
 * rather than copying all retained rows. Resize is the only linear operation. */
export class ViewportRows<T> {
  private data: T[] = []
  private offset = 0
  readonly values: T[]

  constructor() {
    const index = (key: string | symbol) => (typeof key === 'string' && /^(0|[1-9]\d*)$/.test(key) ? Number(key) : -1)
    this.values = new Proxy([] as T[], {
      get: (target, key) => {
        if (key === 'length') return this.data.length
        const row = index(key)
        return row >= 0
          ? row < this.data.length
            ? this.data[(row + this.offset) % this.data.length]
            : undefined
          : Reflect.get(target, key)
      },
      has: (target, key) => {
        const row = index(key)
        return row >= 0 ? row < this.data.length : Reflect.has(target, key)
      },
      set: (_target, key, value) => {
        if (key === 'length') {
          if (value !== this.data.length) {
            this.data = Array.from({ length: value }, (_, row) => this.values[row]!)
            this.offset = 0
          }
        } else {
          const row = index(key)
          if (row < 0) throw new Error(`Invalid viewport row: ${String(key)}`)
          if (row >= this.data.length) this.values.length = row + 1
          this.data[(row + this.offset) % this.data.length] = value
        }
        return true
      },
    })
  }

  scroll(): void {
    if (!this.data.length) return
    this.offset = (this.offset + 1) % this.data.length
    this.values[this.data.length - 1] = undefined as T
  }
}
