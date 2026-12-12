import fsp from 'node:fs/promises'
import { STAT_CONCURRENCY } from './fs-shared'

/** Keep the requested newest paths, including the extra one used for pagination. */
export class NewestFiles {
  private entries: Array<{ path: string; mtime: number }> = []
  constructor(private readonly limit: number) {}

  add(path: string, mtime: number): void {
    this.entries.push({ path, mtime })
    // Merge sorted batches so a small page does not retain the entire walk.
    if (this.limit && this.entries.length >= Math.max(256, 2 * this.limit)) this.trim()
  }

  private trim(): void {
    this.entries.sort((a, b) => b.mtime - a.mtime || a.path.localeCompare(b.path))
    if (this.limit && this.entries.length > this.limit) this.entries.length = this.limit
  }

  paths(): string[] {
    this.trim()
    return this.entries.map((entry) => entry.path)
  }
}

export async function newestPaths(files: string[], limit: number, signal?: AbortSignal): Promise<string[]> {
  const newest = new NewestFiles(limit)
  for (let i = 0; i < files.length; i += STAT_CONCURRENCY) {
    signal?.throwIfAborted()
    const batch = files.slice(i, i + STAT_CONCURRENCY)
    const times = await Promise.all(batch.map((file) => fsp.stat(file).then((s) => s.mtimeMs, () => 0)))
    for (const [index, file] of batch.entries()) newest.add(file, times[index]!)
  }
  signal?.throwIfAborted()
  return newest.paths()
}
