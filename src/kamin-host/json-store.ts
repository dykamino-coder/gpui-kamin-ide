// Atomic JSON-on-disk store — kamin-host twin of `host/json-file-store.ts`
// with the storage directory injected instead of read from Electron's
// `app.getPath("userData")` (this process must stay electron-free).
// Same guarantees: shallow-merge cache + tmp-write + rename.
//
// Persistence is DEBOUNCED + ASYNC: `set()` updates the in-memory cache
// synchronously (so `get()` is always current) but the disk write is coalesced
// onto a timer and done with async fs. The former per-`set()` `writeFileSync`
// blocked the host event loop on EVERY session mutation (editor-state autosave
// fires rapidly) + every extension globalState/secrets/config write, stalling
// all renderer IPC → UI jank. A synchronous last-chance flush on process exit
// preserves durability on clean shutdown.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { rename, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

const FLUSH_DEBOUNCE_MS = 200
const MAX_RETRY_MS = 6400

export class JsonStore<T extends object> {
  private cache: T
  private readonly path: string
  private dirty = false
  private retryMs = FLUSH_DEBOUNCE_MS
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private active: { renaming: boolean; superseded: boolean } | null = null

  // Stores with an unflushed write, flushed synchronously on process exit.
  private static readonly pending = new Set<JsonStore<object>>()
  private static exitHookInstalled = false

  constructor(dataDir: string, name: string, defaults: T) {
    this.path = join(dataDir, `${name}.json`)
    this.cache = this.hydrate(defaults)
  }

  get(): T { return this.cache }

  set(patch: Partial<T>): void {
    this.cache = { ...this.cache, ...patch } // in-memory truth is immediate
    this.dirty = true
    this.scheduleFlush()
  }

  private scheduleFlush(retry = false): void {
    JsonStore.pending.add(this)
    JsonStore.installExitHook()
    if (this.flushTimer || this.active) return
    const delay = retry ? this.retryMs : FLUSH_DEBOUNCE_MS
    this.flushTimer = setTimeout(() => { this.flushTimer = null; void this.flush() }, delay)
    if (retry) {
      // A locked file must neither spin every 200 ms nor keep a closing host alive.
      this.retryMs = Math.min(delay * 2, MAX_RETRY_MS)
      this.flushTimer.unref()
    }
  }

  /** Coalesced async write: loops while `dirty` so a `set()` that lands during
   *  the write is captured, then drops out of the exit-flush set. tmp+rename
   *  keeps the on-disk file atomic. */
  private async flush(): Promise<void> {
    while (this.dirty) {
      const write = { renaming: false, superseded: false }
      this.active = write
      this.dirty = false
      const tmp = `${this.path}.tmp`
      try {
        await writeFile(tmp, JSON.stringify(this.cache, null, 2))
        if (write.superseded) {
          await rm(tmp, { force: true })
        } else {
          write.renaming = true
          await rename(tmp, this.path)
          this.retryMs = FLUSH_DEBOUNCE_MS
        }
      } catch (err) {
        // A successful forced save invalidates a pending rename. Its ENOENT
        // is expected and must not schedule another write of the old state.
        if (!write.superseded) {
          this.dirty = true
          console.warn(`JsonStore(${this.path}): flush failed, will retry:`, err)
          break
        }
      } finally {
        this.active = null
      }
    }
    if (this.dirty) this.scheduleFlush(true)
    else JsonStore.pending.delete(this)
  }

  /** A native close can arrive during either async operation. Never truncate
   *  the file the worker is still writing. If rename is already queued, remove
   *  its source before publishing, so either it committed first or it cannot
   *  replace this newer snapshot. */
  private flushSync(): boolean {
    const tmp = `${this.path}.flush.tmp`
    try {
      writeFileSync(tmp, JSON.stringify(this.cache, null, 2))
      if (this.active?.renaming) rmSync(`${this.path}.tmp`, { force: true })
      renameSync(tmp, this.path)
    } catch (err) {
      this.dirty = true
      this.scheduleFlush(true)
      try { rmSync(tmp, { force: true }) } catch { /* keep the original save error */ }
      console.warn(`JsonStore(${this.path}): forced save failed:`, err)
      return false
    }
    this.retryMs = FLUSH_DEBOUNCE_MS
    if (this.active) this.active.superseded = true
    if (this.flushTimer) clearTimeout(this.flushTimer)
    this.flushTimer = null
    this.dirty = false
    JsonStore.pending.delete(this)
    return true
  }

  /** Force every store with an unflushed write to disk, synchronously — what
   *  process exit does. Writes are debounced (FLUSH_DEBOUNCE_MS), so this is the
   *  only way to make "everything is on disk" true at a chosen moment; a test
   *  that re-opens a data dir without it isn't simulating a restart, it's
   *  simulating a crash inside the debounce window. */
  static flushAllSync(): boolean {
    let saved = true
    for (const store of JsonStore.pending) if (!store.flushSync()) saved = false
    return saved
  }

  private static installExitHook(): void {
    if (JsonStore.exitHookInstalled) return
    JsonStore.exitHookInstalled = true
    process.on("exit", () => { JsonStore.flushAllSync() })
  }

  private hydrate(defaults: T): T {
    if (!existsSync(this.path)) {
      mkdirSync(dirname(this.path), { recursive: true })
      return { ...defaults }
    }
    try {
      const raw = readFileSync(this.path, "utf8")
      const parsed = JSON.parse(raw) as Partial<T>
      return { ...defaults, ...parsed }
    } catch (err) {
      console.warn(`JsonStore(${this.path}): corrupt JSON, falling back to defaults:`, err)
      return { ...defaults }
    }
  }
}
