// Filesystem watcher: ONE native recursive `fs.watch` on the workspace root.
//
// A watch handle per file and directory is what a walking watcher plants: on a
// real workspace a CPU profile showed 17.7 s of synchronous starts on the host's
// event loop, and every webview RPC waited behind them. Events that the system
// drops under load are covered by the tree reading on demand and by the index
// rescanning on gaps.

import * as nodeFs from "node:fs"
import { join as joinPath } from "node:path"
import { recoverIndex } from "./file-index.js"
import { isProfileSizedRoot } from "./profile-root.js"
import { WatchBatch, WatchReads, type IndexEvent } from "./watch-batch.js"

export interface FsEvent {
  kind: "add" | "change" | "unlink" | "addDir" | "unlinkDir"
  /** Absolute, normalised. */
  path: string
}

const GAP_QUIET_MS = 300
const GAP_MAX_WAIT_MS = 3000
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
  gapTimer?: NodeJS.Timeout
  gapDeadline?: NodeJS.Timeout
  recovering?: boolean
  trailingGap?: boolean
  retries: number
}

type SinkFn = (batch: FsEvent[], index: IndexEvent[], recoveredRoot?: string) => void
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
  clearTimeout(old.gapTimer)
  clearTimeout(old.gapDeadline)
  old.watcher?.close()
  pending = new WatchBatch()
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null }
}

function watchRecursive(owner: ActiveWatch): nodeFs.FSWatcher {
  const w = nodeFs.watch(owner.root, { recursive: true }, (kind, filename) => {
    if (active !== owner) return
    if (filename && ignored(filename)) return
    if (!filename || owner.gapTimer) afterQuiet(owner)
    if (!filename) return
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
    deliver(events, index)
  }).catch((err: unknown) => { console.error("fs/watcher batch failed", err) })
}

function deliver(events: FsEvent[], index: IndexEvent[], recoveredRoot?: string): void {
  for (const sink of eventSinks) {
    try { sink(events, index, recoveredRoot) }
    catch (err) { console.error("fs/watcher delivery failed", err) }
  }
}

// Only a nameless callback arms recovery. Named traffic may extend the
// quiet timer but never the deadline measured from the first gap.
function afterQuiet(owner: ActiveWatch): void {
  if (owner.trailingGap) return
  owner.gapDeadline ??= setTimeout(() => { recover(owner) }, GAP_MAX_WAIT_MS).unref()
  clearTimeout(owner.gapTimer)
  owner.gapTimer = setTimeout(() => { recover(owner) }, GAP_QUIET_MS).unref()
}

function recover(owner: ActiveWatch): void {
  clearTimeout(owner.gapTimer)
  clearTimeout(owner.gapDeadline)
  delete owner.gapTimer
  delete owner.gapDeadline
  if (active !== owner) return
  if (owner.recovering) { owner.trailingGap = true; return }
  owner.recovering = true
  owner.queue = owner.queue.then(async () => {
    if (active !== owner) return
    const events = await recoverIndex(owner.root, () => active === owner)
    if (active !== owner || !events) return
    // The index already reflects the walk. Keep extension IPC frames small.
    const limit = 512
    let i = 0
    for (; i + limit < events.length; i += limit) deliver(events.slice(i, i + limit), [])
    deliver(events.slice(i), [], owner.root)
  }).catch((err: unknown) => { console.error("fs/watcher recovery failed", err) }).finally(() => {
    owner.recovering = false
    if (active === owner && owner.trailingGap) {
      owner.trailingGap = false
      recover(owner)
    }
  })
}
