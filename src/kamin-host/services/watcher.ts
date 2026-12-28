// Filesystem watcher: ONE recursive watch on the workspace root (watch-source.ts).
//
// Events that the system drops under load are covered by the tree reading on
// demand and by the index rescanning on gaps.

import { join as joinPath } from "node:path"
import { recoverIndex } from "./file-index.js"
import { isProfileSizedRoot } from "./profile-root.js"
import { WatchBatch, WatchReads, type IndexEvent } from "./watch-batch.js"
import { openSource, type Source } from "./watch-source.js"

export interface FsEvent {
  kind: "add" | "change" | "unlink" | "addDir" | "unlinkDir"
  /** Absolute, normalised. */
  path: string
}

const GAP_QUIET_MS = 300
const GAP_MAX_WAIT_MS = 3000
const READY_WAIT_MS = 1000
const DEBOUNCE_MS = 80                 // Rider-ish; balances ui freshness vs spam.

interface ActiveWatch {
  watcher?: Source
  timer?: NodeJS.Timeout
  root: string
  reads: WatchReads
  queue: Promise<void>
  /** See `watchWorkspace`. */
  heard: Promise<void>
  /** Whoever waits for `heard` waits no longer. */
  letGo: () => void
  gapTimer?: NodeJS.Timeout
  gapDeadline?: NodeJS.Timeout
  recovering?: boolean
  trailingGap?: boolean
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
 *  calling with the same root no-ops. Settles when the index may be read: what
 *  changes after that is heard, or the whole project is compared once more. */
export function watchWorkspace(root: string, delayMs = 0): Promise<void> {
  if (active?.root === root) return active.heard
  // The old watch ends after the new one began: they share a process, which
  // would otherwise end and start again.
  const old = retire()
  try {
    return isProfileSizedRoot(root) ? Promise.resolve() : startWatch(root, delayMs, 0).heard
  } finally { old?.close() }
}

function startWatch(root: string, delayMs: number, retries: number): ActiveWatch {
  let settle: () => void = () => undefined
  const heard = new Promise<void>(resolve => { settle = resolve })
  // Nobody waits for a slow start. The index is read then, and compared after it.
  let late = delayMs > 0 || retries > 0
  const patience = setTimeout(() => { late = true; settle() }, late ? 0 : READY_WAIT_MS)
  patience.unref()
  const letGo = (): void => { clearTimeout(patience); settle() }
  const owner: ActiveWatch = { root, retries, reads: new WatchReads(), queue: Promise.resolve(), heard, letGo }
  active = owner
  const start = (): void => {
    delete owner.timer
    if (active !== owner) return
    try { owner.watcher = open(owner) } catch (err) {
      letGo()
      onWatchError(owner, err)
      return
    }
    void owner.watcher.ready.then(() => {
      letGo()
      if (late && active === owner) afterQuiet(owner)
    })
  }
  if (delayMs === 0) start()
  else {
    owner.timer = setTimeout(start, delayMs)
    owner.timer.unref()
  }
  return owner
}

export function stopWorkspaceWatch(): void { retire()?.close() }

/** Nothing of the active watch is heard any more. Its source is left to close. */
function retire(): Source | undefined {
  const old = active
  if (!old) return undefined
  active = null
  old.letGo()
  clearTimeout(old.timer)
  clearTimeout(old.gapTimer)
  clearTimeout(old.gapDeadline)
  pending = new WatchBatch()
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null }
  return old.watcher
}

function open(owner: ActiveWatch): Source {
  return openSource(owner.root, (kind, name) => {
    if (active !== owner) return
    if (!name || owner.gapTimer) afterQuiet(owner)
    if (!name) return
    pending.push({ kind, path: joinPath(owner.root, name) }, owner.reads, () => active === owner)
    flushTimer ??= setTimeout(() => { flush(owner) }, DEBOUNCE_MS)
  }, (err) => { onWatchError(owner, err) })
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

function deliver(events: FsEvent[], index: IndexEvent[]): void {
  for (const sink of eventSinks) {
    try { sink(events, index) }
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
    for (let i = 0; i < events.length; i += limit) deliver(events.slice(i, i + limit), [])
  }).catch((err: unknown) => { console.error("fs/watcher recovery failed", err) }).finally(() => {
    owner.recovering = false
    if (active === owner && owner.trailingGap) {
      owner.trailingGap = false
      recover(owner)
    }
  })
}
