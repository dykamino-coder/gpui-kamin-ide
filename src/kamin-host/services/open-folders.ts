// Only folders of open chats are worth warming. A read never selects a
// workspace. Selection consumes one complete value or uses the cold path.
import { watchFile, unwatchFile } from "node:fs"
import { normalize } from "node:path"
import type { SessionsSnapshot } from "../../api/types.js"

// Leave one Windows timer tick of headroom in the 25 ms startup budget.
const READY_GRACE_MS = 9
const POLL_MS = 350

interface Entry<T> {
  wanted: boolean
  value?: T
  latest?: Promise<T> | undefined
  refresh: () => void
  changed?: ((value: T) => void) | undefined
  close(): void
}

export class OpenFolders<T> {
  private readonly entries = new Map<string, Entry<T>>()

  constructor(
    private readonly file: (folder: string) => string,
    private readonly read: (path: string) => Promise<T>,
  ) {}

  follow(snapshot: SessionsSnapshot | null): void {
    const projects = new Set(snapshot?.sessions.filter(s => s.open).map(s => s.projectId))
    const wanted = new Set<string>()
    for (const { id, folderPath } of snapshot?.projects ?? []) {
      if (folderPath && projects.has(id) && !folderPath.includes("\0")) wanted.add(normalize(folderPath))
    }
    for (const [folder, entry] of this.entries) {
      // The workspace can outlive the last open chat in its folder.
      entry.wanted = wanted.has(folder)
      if (entry.wanted || (snapshot && entry.changed)) continue
      entry.close()
      this.entries.delete(folder)
    }
    for (const folder of wanted) {
      if (!this.entries.has(folder)) this.watch(folder)
    }
  }

  private watch(folder: string): void {
    const path = this.file(folder)
    // watchFile announces an initially absent file even though the first
    // read is already in flight. It must not replace the read READY awaits.
    const change = (now: { nlink: number }, before: { nlink: number }) => {
      if (now.nlink || before.nlink) entry.refresh()
    }
    let retry: NodeJS.Timeout | undefined
    const entry: Entry<T> = {
      wanted: true,
      refresh: () => {
        clearTimeout(retry)
        const request = this.read(path)
        entry.latest = request
        void request.then(value => {
          if (request !== entry.latest) return
          entry.latest = undefined
          entry.value = value
          entry.changed?.(value)
        }, () => {
          if (request !== entry.latest) return
          entry.latest = undefined
          if (entry.changed) retry = setTimeout(entry.refresh, POLL_MS).unref()
          else delete entry.value
        })
      },
      close: () => {
        clearTimeout(retry)
        entry.changed = undefined
        entry.latest = undefined
        unwatchFile(path, change)
      },
    }
    this.entries.set(folder, entry)
    watchFile(path, { persistent: false, interval: POLL_MS }, change)
    entry.refresh()
  }

  /** Only the reads still outstanding at READY. A slow drive never holds
   * startup for more than this grace period on behalf of another chat. */
  async beforeReady(): Promise<void> {
    const pending = [...this.entries.values()].flatMap(entry => entry.latest ? [entry.latest] : [])
    if (!pending.length) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const limit = new Promise<void>(resolve => { timer = setTimeout(resolve, READY_GRACE_MS) })
    await Promise.race([Promise.allSettled(pending), limit])
    clearTimeout(timer)
  }

  listen(folder: string, changed: (value: T) => void): (() => void) | undefined {
    const key = normalize(folder)
    const entry = this.entries.get(key)
    if (!entry) return undefined
    entry.changed = changed
    return () => {
      entry.changed = undefined
      if (!entry.wanted && this.entries.get(key) === entry) {
        entry.close()
        this.entries.delete(key)
      }
    }
  }

  // A move can precede the first poll. Recheck on selection, coalescing
  // rapid switches to the same path while the disk is busy.
  verify(folder: string): void {
    const entry = this.entries.get(normalize(folder))
    if (entry && !entry.latest) entry.refresh()
  }

  get(folder: string): T | undefined { return this.entries.get(normalize(folder))?.value }
  // Different case can name a separate directory even on Windows.
  // Re-read possible aliases after our write instead of sharing their data.
  async refreshAliases(folder: string): Promise<void> {
    if (process.platform !== "win32") return
    const key = normalize(folder)
    const reads = []
    for (const [other, entry] of this.entries) {
      if (other === key || other.toLowerCase() !== key.toLowerCase()) continue
      entry.refresh()
      if (entry.latest) reads.push(entry.latest)
    }
    await Promise.allSettled(reads)
  }

  // A completed cold read or our own rename supersedes an older read.
  remember(folder: string, value: T): void {
    const entry = this.entries.get(normalize(folder))
    if (!entry) return
    entry.latest = undefined
    entry.value = value
  }
}
