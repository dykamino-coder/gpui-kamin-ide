// Keep the extension stream intact. Only the index can consume one change
// per path between structural events, using the same metadata as the watcher.
import { lstat, stat } from "node:fs/promises"
import { setTimeout as wait } from "node:timers/promises"
import type { FsEvent } from "./watcher.js"

export type IndexEvent = FsEvent & { file?: { size: number; mtimeMs: number } | null }
interface Raw { path: string; kind: "change" | "rename" }
interface Lookup { raw: Raw; events: IndexEvent[] }
const CONCURRENCY = 8
const RETRY_MS = 100

async function classify({ kind, path }: Raw, current: () => boolean): Promise<IndexEvent[]> {
  for (let attempt = 0; current(); attempt++) {
    try {
      const info = await lstat(path)
      // The extension watcher follows links. The index never indexes a link
      // as a regular file, even if its target is a file.
      const target = info.isSymbolicLink() ? await stat(path) : info
      if (target.isDirectory()) return kind === "rename" ? [{ path, kind: "addDir" }] : []
      const file = info.isFile() ? { size: info.size, mtimeMs: info.mtimeMs } : null
      return [{ path, kind: kind === "rename" ? "add" : "change", file }]
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === "ENOENT" || code === "ENOTDIR") {
        // A change may have been followed by removal before the batch ran.
        if (kind === "change") return [{ path, kind, file: null }]
        return [{ path, kind: "unlink" }, { path, kind: "unlinkDir" }]
      }
      console.warn("fs/watcher metadata unavailable", kind, path, code, attempt + 1)
      if (attempt === 2) {
        // Do not invent a deletion or stall unrelated paths indefinitely.
        // Invalidate extension caches while keeping the last indexed row.
        return [{ path, kind: "change" }]
      }
      await wait(RETRY_MS * (attempt + 1))
    }
  }
  return []
}

// Share the limit across overlapping batches. Start structural lookups on
// arrival so a delete followed by a create need not sample the final state twice.
export class WatchReads {
  private available = CONCURRENCY
  private readonly waiting: ((() => void) | undefined)[] = []
  private head = 0

  async read(lookup: Lookup, current: () => boolean): Promise<void> {
    if (this.available) this.available--
    else await new Promise<void>(resolve => { this.waiting.push(resolve) })
    try {
      lookup.events = await classify(lookup.raw, current)
    } finally {
      const next = this.waiting[this.head]
      if (next) {
        this.waiting[this.head++] = undefined
        if (this.head === this.waiting.length) {
          this.head = 0
          this.waiting.length = 0
        }
        next()
      } else this.available++
    }
  }
}

export class WatchBatch {
  private readonly changes = new Map<string, Lookup>()
  private readonly stream: Lookup[] = []
  private readonly unique: Lookup[] = []
  private readonly jobs: Promise<void>[] = []

  private startChanges(reads: WatchReads, current: () => boolean): void {
    for (const lookup of this.changes.values()) this.jobs.push(reads.read(lookup, current))
    this.changes.clear()
  }

  push(raw: Raw, reads: WatchReads, current: () => boolean): void {
    if (raw.kind === "rename") this.startChanges(reads, current)
    let lookup = this.changes.get(raw.path)
    if (!lookup) {
      lookup = { raw, events: [] }
      this.unique.push(lookup)
      if (raw.kind === "change") this.changes.set(raw.path, lookup)
      else this.jobs.push(reads.read(lookup, current))
    }
    this.stream.push(lookup)
  }

  async resolve(reads: WatchReads, current: () => boolean) {
    this.startChanges(reads, current)
    await Promise.all(this.jobs)
    const events: FsEvent[] = []
    for (const lookup of this.stream) {
      for (const { kind, path } of lookup.events) events.push({ kind, path })
    }
    const index = this.unique.flatMap(lookup => lookup.events.filter(e => e.kind !== "change" || e.file !== undefined))
    return { events, index }
  }
}
