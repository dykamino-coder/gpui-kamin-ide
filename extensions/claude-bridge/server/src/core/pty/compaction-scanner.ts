// ============================================================================
// Shared compaction discovery. Directory events mark changed JSONL metadata;
// one debounced scan fans out to every watcher in the directory. A periodic
// reconciliation covers dropped events. Transcript content is never opened.
// ============================================================================

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { transcriptIdOf } from '../conversation/native-paths'
import { watchActivity, type ActivityWatch } from '../utils/file-activity'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.compaction-scanner')

export interface CompactionSub {
  /** Directory to scan (the session's slug dir). Fixed for the sub's lifetime. */
  readonly dir: string
  /** File the watcher currently tails — the watcher mutates this on switch. */
  currentFilePath: string
  /** PTY session create time — a candidate must be born after this to count. */
  readonly sessionCreatedAt: number
  /** Transcripts the session explicitly left (resume): never candidates again. */
  readonly left?: ReadonlySet<string>
  /** The one file the CLI named before it existed; asked once it is there. */
  readonly awaits?: (candidate: string) => boolean
  /** Invoked with the newer file when a compaction / new conversation appears. */
  onNewer: (candidate: string) => void
}

// Native events scan changed names. Full metadata refresh also bounds caches.
const RECONCILE_MS = 60_000
const CACHE_LIMIT = 4096

interface DirectoryState {
  stats: Map<string, fs.Stats>
  dirty: Set<string>
  watcher: ActivityWatch | null
  fullAt: number
}

export class CompactionScanner {
  private byDir = new Map<string, Set<CompactionSub>>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private pendingDirs = new Set<string>()
  private sweeping = false
  private directories = new Map<string, DirectoryState>()

  /** Register a subscriber; returns an unsubscribe fn. The shared timer starts
   *  on the first subscriber and stops when the last one leaves. */
  subscribe(sub: CompactionSub): () => void {
    let set = this.byDir.get(sub.dir)
    if (!set) {
      set = new Set()
      this.byDir.set(sub.dir, set)
      const state: DirectoryState = { stats: new Map(), dirty: new Set(), watcher: null, fullAt: -Infinity }
      this.directories.set(sub.dir, state)
      state.watcher = watchActivity(
        sub.dir,
        (name) => {
          if (!name || state.dirty.size >= CACHE_LIMIT) state.fullAt = -Infinity
          else if (transcriptIdOf(name)) state.dirty.add(name)
          this.schedule(sub.dir)
        },
        async () => {
          state.fullAt = -Infinity
          await this.sweep(sub.dir)
        },
      )
    }
    set.add(sub)
    this.schedule(sub.dir)
    return () => {
      const s = this.byDir.get(sub.dir)
      if (s) {
        s.delete(sub)
        if (s.size === 0) {
          this.byDir.delete(sub.dir)
          this.directories.get(sub.dir)?.watcher?.close()
          this.directories.delete(sub.dir)
          this.pendingDirs.delete(sub.dir)
        }
      }
      if (this.byDir.size === 0 && this.timer) {
        clearTimeout(this.timer)
        this.timer = null
      }
    }
  }

  private schedule(dir?: string): void {
    if (dir) this.pendingDirs.add(dir)
    if (this.timer || !this.pendingDirs.size) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.run()
    }, 20)
    this.timer.unref?.()
  }

  /** Explicit callers may refresh all directories; recovery selects one. */
  async sweep(dir?: string): Promise<void> {
    for (const selected of dir ? [dir] : this.byDir.keys()) this.pendingDirs.add(selected)
    await this.run()
  }

  private async run(): Promise<void> {
    if (this.sweeping) return
    this.sweeping = true
    const selected = [...this.pendingDirs]
    this.pendingDirs.clear()
    try {
      // Snapshot the dir list — onNewer callbacks can mutate byDir mid-loop.
      for (const dir of selected) {
        const subs = this.byDir.get(dir)
        if (!subs || subs.size === 0) continue

        const state = this.directories.get(dir)!
        const full = !state.watcher || Date.now() - state.fullAt >= RECONCILE_MS
        let names: string[]
        const dirty = [...state.dirty]
        state.dirty.clear()
        if (full) {
          try {
            names = (await fsp.readdir(dir, { withFileTypes: true }))
              .filter((d) => d.isFile() && transcriptIdOf(d.name))
              .map((d) => d.name)
          } catch {
            continue
          }
          state.stats.clear()
          state.fullAt = Date.now()
        } else names = dirty
        const stats = state.stats
        // Bound filesystem concurrency and retained metadata. Very large
        // directories use a safety rescan rather than growing the cache forever.
        const overflow: Array<[string, fs.Stats]> = []
        for (const name of names) {
          const p = path.join(dir, name)
          try {
            const st = await fsp.stat(p)
            if (!st.isFile()) {
              stats.delete(p)
              continue
            }
            if (stats.has(p) || stats.size < CACHE_LIMIT) stats.set(p, st)
            else {
              overflow.push([p, st])
              state.fullAt = -Infinity
            }
          } catch {
            stats.delete(p)
          }
          // Overflow candidates are compared immediately, never retained.
          for (const [candidate, st] of overflow.splice(0)) {
            for (const sub of [...subs]) {
              const cur = stats.get(sub.currentFilePath) ?? (await fsp.stat(sub.currentFilePath).catch(() => null))
              if (
                cur &&
                candidate !== sub.currentFilePath &&
                !sub.left?.has(candidate) &&
                st.mtimeMs > cur.mtimeMs &&
                st.birthtimeMs > sub.sessionCreatedAt
              )
                sub.onNewer(candidate)
            }
          }
        }

        for (const sub of [...subs]) {
          let cur = stats.get(sub.currentFilePath)
          // Current file not in this dir's cache (rare edge) — stat it directly
          // rather than miss a compaction; skip the tick if it too is gone.
          if (!cur) {
            try {
              cur = await fsp.stat(sub.currentFilePath)
            } catch {
              continue
            }
          }
          for (const [p, st] of stats) {
            if (p === sub.currentFilePath || sub.left?.has(p)) continue
            if (sub.awaits?.(p) || (st.mtimeMs > cur.mtimeMs && st.birthtimeMs > sub.sessionCreatedAt)) {
              sub.onNewer(p) // first qualifying candidate wins (parity with old scan)
              break
            }
          }
        }
      }
    } finally {
      this.sweeping = false
      if (this.pendingDirs.size) this.schedule()
    }
  }
}

/** Process-wide shared scanner instance. */
export const compactionScanner = new CompactionScanner()
