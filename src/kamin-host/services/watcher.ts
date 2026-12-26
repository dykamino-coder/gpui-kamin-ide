// Filesystem watcher: ONE native recursive `fs.watch` on the workspace root.
//
// A watch handle per file and directory is what a walking watcher plants: on a
// real workspace a CPU profile showed 17.7 s of synchronous starts on the host's
// event loop, and every webview RPC waited behind them. Events that the system
// drops under load are covered by the tree reading on demand and by the index
// rescanning on gaps.

import * as nodeFs from "node:fs"
import { join as joinPath } from "node:path"
import { isProfileSizedRoot } from "./profile-root.js"
import { WatchBatch, WatchReads, type IndexEvent } from "./watch-batch.js"

export interface FsEvent {
  kind: "add" | "change" | "unlink" | "addDir" | "unlinkDir"
  /** Absolute, normalised. */
  path: string
}

const DEBOUNCE_MS = 80                 // Rider-ish; balances ui freshness vs spam.
// Match from the chosen project down. An ancestor such as .codex or
// OneDrive must not disable every notification for an explicitly opened repo.
const SKIP = [
  /(^|[\\/])\./,
  /(^|[\\/])(node_modules|dist|out|target|build|__pycache__)([\\/]|$)/,
  /(^|[\\/])(AppData|Application Data|Local Settings|OneDrive|Dropbox|Google Drive)([\\/]|$)/i,
  /(^|[\\/])(Start Menu|Recent|SendTo|Templates|NetHood|PrintHood|Cookies|\$Recycle\.Bin)([\\/]|$)/i,
  /(^|[\\/])(Windows|Program Files( \(x86\))?|ProgramData)([\\/]|$)/i,
  /(^|[\\/])NTUSER\.DAT/i,
]

function ignored(name: string): boolean {
  return SKIP.some(re => re.test(name))
}

interface ActiveWatch {
  watcher?: nodeFs.FSWatcher
  timer?: NodeJS.Timeout
  root: string
  reads: WatchReads
  queue: Promise<void>
  retries: number
}

type SinkFn = (batch: FsEvent[], index: IndexEvent[]) => void
let active: ActiveWatch | null = null
const WATCHER_RESTART_DELAY_MS = 5000
const WATCHER_RESTART_MAX = 5

function onWatchError(owner: ActiveWatch, err: unknown): void {
  if (active !== owner || owner.timer) return
  console.warn("fs/watcher error:", err)
  const code = (err as NodeJS.ErrnoException | null)?.code
  if (owner.watcher && (code === "EPERM" || code === "EACCES" || code === "ENOENT")) return
  if (owner.retries >= WATCHER_RESTART_MAX) {
    stopWorkspaceWatch()
    return
  }
  owner.timer = setTimeout(() => {
    if (active !== owner) return
    stopWorkspaceWatch()
    startWatch(owner.root, 0, owner.retries + 1)
  }, WATCHER_RESTART_DELAY_MS)
  owner.timer.unref()
}

let pending = new WatchBatch()
let flushTimer: ReturnType<typeof setTimeout> | null = null
const eventSinks = new Set<SinkFn>()

/** Subscribe to fs-event batches: the file index and `vscode.workspace.
 *  createFileSystemWatcher`. Returns an unsubscribe. */
export function addEventSink(fn: SinkFn): () => void {
  eventSinks.add(fn)
  return () => { eventSinks.delete(fn) }
}

/** Start watching `root`. Replaces any existing watcher. Idempotent —
 *  calling with the same root no-ops. */
export function watchWorkspace(root: string, delayMs = 0): void {
  if (active?.root === root) return
  stopWorkspaceWatch()
  if (!isProfileSizedRoot(root)) startWatch(root, delayMs, 0)
}

function startWatch(root: string, delayMs: number, retries: number): void {
  const owner: ActiveWatch = { root, retries, reads: new WatchReads(), queue: Promise.resolve() }
  active = owner
  const start = (): void => {
    delete owner.timer
    if (active !== owner) return
    try { owner.watcher = watchRecursive(owner) } catch (err) { onWatchError(owner, err) }
  }
  if (delayMs === 0) start()
  else {
    owner.timer = setTimeout(start, delayMs)
    owner.timer.unref()
  }
}

export function stopWorkspaceWatch(): void {
  const old = active
  if (!old) return
  active = null
  clearTimeout(old.timer)
  old.watcher?.close()
  pending = new WatchBatch()
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null }
}

function watchRecursive(owner: ActiveWatch): nodeFs.FSWatcher {
  const w = nodeFs.watch(owner.root, { recursive: true }, (kind, filename) => {
    if (!filename || active !== owner || ignored(filename)) return
    pending.push({ kind, path: joinPath(owner.root, filename) }, owner.reads, () => active === owner)
    flushTimer ??= setTimeout(() => { flush(owner) }, DEBOUNCE_MS)
  })
  w.on("error", (err: unknown) => { onWatchError(owner, err) })
  return w
}

function flush(owner: ActiveWatch): void {
  const batch = pending
  pending = new WatchBatch()
  flushTimer = null
  const current = () => active === owner
  const ready = batch.resolve(owner.reads, current)
  owner.queue = owner.queue.then(async () => {
    const { events, index } = await ready
    if (!current() || !events.length) return
    for (const sink of eventSinks) {
      try { sink(events, index) }
      catch (err) { console.error("fs/watcher delivery failed", err) }
    }
  }).catch((err: unknown) => { console.error("fs/watcher batch failed", err) })
}
