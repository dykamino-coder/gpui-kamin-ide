// What a changed name means: the system tells only that something happened to it.
import { stat } from "node:fs/promises"
import { setTimeout as wait } from "node:timers/promises"
import type { FsEvent } from "./watcher.js"

interface Raw { path: string; kind: "change" | "rename" }
interface Lookup { raw: Raw; events: FsEvent[] }
const CONCURRENCY = 8
const RETRY_MS = 100

async function classify({ kind, path }: Raw, current: () => boolean): Promise<FsEvent[]> {
  for (let attempt = 0; current(); attempt++) {
    try {
      const folder = (await stat(path)).isDirectory()
      if (folder) return kind === "rename" ? [{ path, kind: "addDir" }] : []
      return [{ path, kind: kind === "rename" ? "add" : "change" }]
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === "ENOENT" || code === "ENOTDIR") {
        // A change may have been followed by removal before the batch ran.
        if (kind === "change") return [{ path, kind }]
        return [{ path, kind: "unlink" }]
      }
      console.warn("fs/watcher metadata unavailable", kind, path, code, attempt + 1)
      // Do not invent a deletion or stall unrelated paths indefinitely.
      if (attempt === 2) return [{ path, kind: "change" }]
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
  private readonly jobs: Promise<void>[] = []

  private startChanges(reads: WatchReads, current: () => boolean): void {
    for (const lookup of this.changes.values()) this.jobs.push(reads.read(lookup, current))
    this.changes.clear()
  }

  push(raw: Raw, reads: WatchReads, current: () => boolean): void {
    if (raw.kind === "rename") this.startChanges(reads, current)
    // One write is several changes of the same file: they are told as one.
    if (this.changes.has(raw.path)) return
    const lookup: Lookup = { raw, events: [] }
    if (raw.kind === "change") this.changes.set(raw.path, lookup)
    else this.jobs.push(reads.read(lookup, current))
    this.stream.push(lookup)
  }

  async resolve(reads: WatchReads, current: () => boolean): Promise<FsEvent[]> {
    this.startChanges(reads, current)
    await Promise.all(this.jobs)
    return this.stream.flatMap(lookup => lookup.events)
  }
}