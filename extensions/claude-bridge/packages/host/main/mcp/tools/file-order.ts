import fs from 'node:fs'
import { setImmediate as yieldLoop } from 'node:timers/promises'
import { STAT_CONCURRENCY } from './fs-shared'

interface Entry { path: string; mtime: number }

// Use the same path order on every host, independent of its collation locale.
function compare(a: Entry, b: Entry): number {
  return b.mtime - a.mtime || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
}

/** Keep only the requested newest files (including any pagination lookahead).
 * Once full, the heap's root is the worst retained entry. Zero means no limit. */
export class NewestFiles {
  private entries: Entry[] = []
  private heap = false
  constructor(private readonly limit: number) {}

  add(path: string, mtime: number): void {
    const entries = this.entries
    if (!this.limit || entries.length < this.limit) {
      entries.push({ path, mtime })
      return
    }
    if (!this.heap) {
      for (let i = Math.floor(entries.length / 2) - 1; i >= 0; i--) this.sift(i)
      this.heap = true
    }
    const worst = entries[0]!
    if (mtime < worst.mtime || (mtime === worst.mtime && path >= worst.path)) return
    worst.path = path
    worst.mtime = mtime
    this.sift(0)
  }

  private sift(i: number): void {
    const entries = this.entries
    const value = entries[i]!
    while (2 * i + 1 < entries.length) {
      let child = 2 * i + 1
      if (child + 1 < entries.length && compare(entries[child + 1]!, entries[child]!) > 0) child++
      if (compare(value, entries[child]!) >= 0) break
      entries[i] = entries[child]!
      i = child
    }
    entries[i] = value
  }

  paths(): string[] {
    this.heap = false
    return this.entries.sort(compare).map((entry) => entry.path)
  }
}

// One completion per batch. Feed the heap directly instead of allocating
// promises and a second array of timestamps for every path in the batch.
function rankBatch(batch: string[], newest: NewestFiles): Promise<void> {
  return new Promise(resolve => {
    let pending = batch.length
    for (const file of batch) {
      const finish = (mtime: number) => {
        newest.add(file, mtime)
        if (--pending === 0) resolve()
      }
      try {
        fs.stat(file, (error, stats) => finish(error ? 0 : stats.mtimeMs))
      } catch {
        // Invalid path arguments can fail synchronously on either platform.
        finish(0)
      }
    }
  })
}

export type DenyPath = (file: string) => boolean | Promise<boolean>

/** Resolve a bounded group before counting or ranking any of its paths. */
export async function visiblePaths(files: string[], denied: DenyPath, signal?: AbortSignal): Promise<string[]> {
  const visible: string[] = []
  for (let i = 0; i < files.length; i += STAT_CONCURRENCY) {
    if (i && i % 256 === 0) await yieldLoop()
    signal?.throwIfAborted()
    const group = files.slice(i, i + STAT_CONCURRENCY)
    const hidden = await Promise.all(group.map(file => denied(file)))
    signal?.throwIfAborted()
    for (const [index, file] of group.entries()) if (!hidden[index]) visible.push(file)
  }
  return visible
}

export async function newestPaths(
  files: Iterable<string>, limit: number, signal?: AbortSignal, onProgress?: () => void,
  denied?: DenyPath,
): Promise<string[]> {
  signal?.throwIfAborted()
  const iterator = files[Symbol.iterator]()
  let next = iterator.next()
  if (next.done) return []
  const first = next.value
  next = iterator.next()
  if (next.done) return denied ? visiblePaths([first], denied, signal) : [first]
  const newest = new NewestFiles(limit)
  const rest = function* () {
    yield first
    while (!next.done) {
      yield next.value
      next = iterator.next()
    }
  }
  const batch: string[] = []
  const flush = async () => {
    signal?.throwIfAborted()
    const allowed = denied ? await visiblePaths(batch, denied, signal) : batch
    if (allowed.length) await rankBatch(allowed, newest)
    else await yieldLoop()
    onProgress?.()
    signal?.throwIfAborted()
    batch.length = 0
  }
  // Windows opens a handle for each stat. Keep several requests in flight.
  // On Linux avoid the thread pool for hot metadata until storage stalls.
  let asyncIO = !!denied || process.platform === 'win32'
  let start = performance.now()
  let i = 0
  for (const file of rest()) {
    if (asyncIO) {
      batch.push(file)
      if (batch.length === STAT_CONCURRENCY * 2) await flush()
      continue
    }
    let mtime = 0
    try { mtime = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0 } catch { /* disappeared */ }
    newest.add(file, mtime)
    if (++i !== 1 && i % 32 !== 0) continue
    const elapsed = performance.now() - start
    if (elapsed < 2) continue
    onProgress?.()
    await yieldLoop()
    signal?.throwIfAborted()
    if (elapsed >= 8) asyncIO = true
    start = performance.now()
  }
  if (batch.length) await flush()
  signal?.throwIfAborted()
  return newest.paths()
}
