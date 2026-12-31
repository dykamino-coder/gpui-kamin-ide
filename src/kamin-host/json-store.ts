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
import { randomUUID } from "node:crypto"
import { rmSync, writeFileSync } from "node:fs"
import { rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { beginWrite, confirmWrites } from "./confirm-writes.js"
import { renameWithRetry, renameWithRetrySync } from "./rename.js"
import { cleanStoreTemps, notice, recover, retainPrevious, retainPreviousAsync, type Repair } from "./store-recovery.js"

const FLUSH_DEBOUNCE_MS = 200
const READ_RETRIES = 3
const READ_DELAY_MS = 20
const MAX_RETRY_MS = 6400
const CLOSE_RETRY_MS = 100

export class JsonStore<T extends object> {
  private cache?: T
  private memoryOnly = false
  private good = false
  private readonly previous: string | undefined
  private readonly listeners = new Set<() => void>()
  private readonly path: string
  private writing: Promise<void> | undefined
  private warned = false
  private dirty = false
  private static closingUntil = 0
  private retryMs = FLUSH_DEBOUNCE_MS
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  /** The write in progress, until it is on the disk or refused. */
  private turn: Promise<void> | undefined
  private active: { tmp: string; renaming: boolean; superseded: boolean } | null = null

  // Stores with an unflushed write, flushed synchronously on process exit.
  private static readonly pending = new Set<JsonStore<object>>()
  private static exitHookInstalled = false

  constructor(dataDir: string, name: string, defaults: T, repair?: Repair) {
    this.path = join(dataDir, `${name}.json`)
    cleanStoreTemps(this.path)
    this.previous = name === "sessions" || name === "config" ? `${this.path}.previous` : undefined
    const load = (): boolean => {
      try {
        const result = recover(this.path, this.previous, repair)
        this.cache = { ...defaults, ...result.fields }
        this.good = result.good
        this.memoryOnly = result.memoryOnly
        return true
      } catch { return false }
    }
    for (let attempt = 0; attempt < READ_RETRIES; attempt++) {
      if (load()) return
      Atomics.wait(new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT)), 0, 0, READ_DELAY_MS)
    }
    notice(this.path, "file is busy", "Another program holds the file. KaminADE loads it as soon as it is free.")
    const retry = (ms: number): void => {
      setTimeout(() => {
        if (!load()) { retry(Math.min(ms * 2, MAX_RETRY_MS)); return }
        if (this.good) notice(this.path, "loaded", "The file is free again. You can make changes.")
        for (const listener of this.listeners) listener()
        this.listeners.clear()
      }, ms).unref()
    }
    retry(FLUSH_DEBOUNCE_MS)
  }

  whenAvailable(): Promise<void> | undefined {
    return this.available ? undefined : new Promise(resolve => { this.onRecovery(resolve) })
  }

  get available(): boolean { return this.cache !== undefined }

  onRecovery(fn: () => void): () => void {
    if (!this.available) this.listeners.add(fn)
    return () => { this.listeners.delete(fn) }
  }

  get(): T {
    if (!this.cache) throw new Error(`STORE_UNAVAILABLE: ${this.path} is temporarily unavailable. Try again later.`)
    return this.cache
  }

  set(patch: Partial<T>): void {
    beginWrite()
    this.cache = { ...this.get(), ...patch }
    if (this.memoryOnly) { JsonStore.pending.add(this); return }
    this.dirty = true
    this.scheduleFlush()
  }

  private scheduleFlush(retry = false): void {
    JsonStore.pending.add(this)
    JsonStore.installExitHook()
    if (this.flushTimer || this.active) return
    // Coalesce edits made during deactivation too. The final drain bypasses this timer.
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
  private flush(): Promise<void> {
    if (this.flushTimer) clearTimeout(this.flushTimer)
    this.flushTimer = null
    this.writing ??= this.publish().finally(() => { this.writing = undefined })
    return this.writing
  }

  /** One deadline per process. Existing writers and edits from deactivation
   * keep publishing alongside cleanup. The supervisor bounds stalled I/O. */
  static startClosing(ms: number): void {
    JsonStore.closingUntil = performance.now() + ms
    for (const store of JsonStore.pending) if (!store.memoryOnly) void store.flush()
  }

  /** What was set before the call is on the disk. Edits may go on without an
   * end, so it takes no more than the write in progress and the one after it. */
  private async settle(): Promise<boolean> {
    if (this.memoryOnly) return false
    for (let turns = 0; turns < 2 && (this.turn || this.dirty); turns++) {
      // The last write is just ending: the next one starts after it.
      if (!this.turn) await this.writing
      void this.flush()
      if (!this.turn) return !this.dirty
      await this.turn
      if (this.warned) return false
    }
    return true
  }

  /** One writer per destination, including close. A live save asks each store
   * once. The last one of the process rechecks all stores after the slowest one
   * settles, since another may have been edited in the meantime. */
  static async flushAll(closing = false): Promise<boolean> {
    if (!closing) return await confirmWrites([...JsonStore.pending].map(async store => await store.settle()))
    while (JsonStore.pending.size) {
      const saved = await confirmWrites([...JsonStore.pending].map(async store => {
        if (store.memoryOnly) return false
        await store.flush()
        return !store.dirty || !store.warned
      }), closing)
      if (!saved) return false
    }
    return true
  }

  private async publish(): Promise<void> {
    while (this.dirty) {
      const write = { tmp: `${this.path}.${randomUUID()}.tmp`, renaming: false, superseded: false }
      let done!: () => void
      this.turn = new Promise(resolve => { done = resolve })
      this.active = write
      this.dirty = false
      const tmp = write.tmp
      try {
        await writeFile(tmp, JSON.stringify(this.cache, null, this.previous ? undefined : 2), { flag: "wx", flush: true, mode: 0o600 })
        if (!write.superseded && this.previous && this.good) await retainPreviousAsync(this.path, this.previous)
        if (write.superseded) {
          await rm(tmp, { force: true })
        } else {
          write.renaming = true
          await renameWithRetry(tmp, this.path)
          if (this.warned) notice(this.path, "saved", "Pending changes have been saved.")
          this.warned = false
          this.good = true
          this.retryMs = FLUSH_DEBOUNCE_MS
        }
      } catch (err) {
        // A successful forced save invalidates a pending rename. Its ENOENT
        // is expected and must not schedule another write of the old state.
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") void rm(tmp, { force: true }).catch(() => undefined)
        if (!write.superseded) {
          this.dirty = true
          if (!this.warned) notice(this.path, "save failed", "Changes are still in memory. Retrying automatically.", true)
          else if (!JsonStore.closingUntil) console.warn(`JsonStore(${this.path}): flush failed, will retry:`, err)
          this.warned = true
          if (performance.now() >= JsonStore.closingUntil) break
          await new Promise(resolve => setTimeout(resolve, CLOSE_RETRY_MS))
        }
      } finally {
        this.active = null
        this.turn = undefined
        done()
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
    if (this.memoryOnly) return false
    const tmp = `${this.path}.${randomUUID()}.tmp`
    try {
      writeFileSync(tmp, JSON.stringify(this.cache, null, this.previous ? undefined : 2), { flag: "wx", flush: true, mode: 0o600 })
      if (this.active?.renaming) rmSync(this.active.tmp, { force: true })
      if (this.previous && this.good) retainPrevious(this.path, this.previous, "exit")
      renameWithRetrySync(tmp, this.path, "exit")
      this.good = true
    } catch (err) {
      this.dirty = true
      this.scheduleFlush(true)
      try { if ((err as NodeJS.ErrnoException).code !== "EEXIST") rmSync(tmp, { force: true }) } catch { /* keep the original save error */ }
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

  /** Last chance when Node can no longer schedule work. Live save barriers
   * must await flushAll() instead, including while a rename is in flight. */
  static flushAllSync(): boolean {
    let saved = true
    for (const store of JsonStore.pending) if (!store.flushSync()) saved = false
    return saved
  }

  private static installExitHook(): void {
    if (JsonStore.exitHookInstalled) return
    JsonStore.exitHookInstalled = true
    process.on("exit", JsonStore.emergencySave)
  }

  private static readonly emergencySave = () => { JsonStore.flushAllSync() }

  /** The supervisor has already drained the writers or hit its deadline.
   * A synchronous second attempt in the exit hook could hang for minutes. */
  static exitAfterDrain(saved: boolean): never {
    process.off("exit", JsonStore.emergencySave)
    process.exit(saved ? 0 : 1)
  }
}
