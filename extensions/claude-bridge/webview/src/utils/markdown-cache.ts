/** UTF-16 upper bound includes both input and output; large entries bypass it. */
export class MarkdownCache {
  private readonly entries = new Map<string, string>()
  retainedBytes = 0

  constructor(private readonly maxBytes = 256 * 1024, private readonly maxEntries = 256) {}

  get(key: string): string | undefined {
    const value = this.entries.get(key)
    if (value !== undefined) {
      this.entries.delete(key)
      this.entries.set(key, value)
    }
    return value
  }

  set(key: string, value: string): void {
    const previous = this.entries.get(key)
    if (previous !== undefined) {
      this.retainedBytes -= 2 * (key.length + previous.length)
      this.entries.delete(key)
    }
    const bytes = 2 * (key.length + value.length)
    if (bytes > this.maxBytes) return
    this.entries.set(key, value)
    this.retainedBytes += bytes
    while (this.retainedBytes > this.maxBytes || this.entries.size > this.maxEntries) {
      const oldest = this.entries.entries().next().value
      if (!oldest) break
      this.entries.delete(oldest[0])
      this.retainedBytes -= 2 * (oldest[0].length + oldest[1].length)
    }
  }
}
