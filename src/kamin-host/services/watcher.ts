// Filesystem events for `vscode.workspace.createFileSystemWatcher`: ONE recursive
// watch on the open folder (watch-source.ts), and only while an extension listens.
// The window follows the disk by itself (crates/folder-watch).
//
// Events that the system drops under load are lost, as they are in VS Code.

import { join as joinPath } from "node:path"
import { isProfileSizedRoot } from "./profile-root.js"
import { WatchBatch, WatchReads } from "./watch-events.js"
import { openSource, type Source } from "./watch-source.js"

export interface FsEvent {
  kind: "add" | "change" | "unlink" | "addDir"
  /** Absolute, normalised. */
  path: string
}

const DEBOUNCE_MS = 80                 // Rider-ish; balances freshness vs spam.
const RESTART_DELAY_MS = 5000
const RESTART_MAX = 5

interface ActiveWatch {
  root: string
  watcher?: Source
  timer?: NodeJS.Timeout
  reads: WatchReads
  queue: Promise<void>
  retries: number
}

type SinkFn = (batch: FsEvent[]) => void
const sinks = new Set<SinkFn>()
let folder: string | null = null
let active: ActiveWatch | null = null
let pending = new WatchBatch()
let flushTimer: NodeJS.Timeout | null = null

/** Subscribe to batches of events. Returns an unsubscribe. */
export function addEventSink(fn: SinkFn): () => void {
  sinks.add(fn)
  follow()
  return () => {
    sinks.delete(fn)
    if (!sinks.size && retiring) {
      retiring.close()
      retiring = undefined
    }
    follow()
  }
}

// While the parent validates a different project, immediately suppress the old
// events but retain the handle for the handover. Dropping the last handle
// here would synchronously spawn a fresh Windows watcher on every switch.
let retiring: Source | undefined
export function suspendWorkspace(): void {
  folder = null
  retiring ??= retire()
}

/** The open folder. Null when none is open. */
export function watchWorkspace(root: string | null): void {
  folder = root
  try { follow() } finally {
    retiring?.close()
    retiring = undefined
  }
}

/** Watches the open folder while somebody listens. */
function follow(): void {
  const root = sinks.size && folder && !isProfileSizedRoot(folder) ? folder : null
  if ((active?.root ?? null) === root) return
  // The old watch ends after the new one began: they share a process, which
  // would otherwise end and start again.
  const old = retire()
  try { if (root) start(root, 0) } finally { old?.close() }
}

function start(root: string, retries: number): void {
  const owner: ActiveWatch = { root, retries, reads: new WatchReads(), queue: Promise.resolve() }
  active = owner
  try { owner.watcher = open(owner) } catch (err) { failed(owner, err) }
}

/** Nothing of the active watch is heard any more. Its source is left to close. */
function retire(): Source | undefined {
  const old = active
  active = null
  clearTimeout(old?.timer)
  pending = new WatchBatch()
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null }
  return old?.watcher
}

function failed(owner: ActiveWatch, err: unknown): void {
  if (active !== owner || owner.timer) return
  console.warn("fs/watcher error:", err)
  const code = (err as NodeJS.ErrnoException | null)?.code
  if (owner.watcher && (code === "EPERM" || code === "EACCES" || code === "ENOENT")) return
  if (owner.retries >= RESTART_MAX) {
    retire()?.close()
    return
  }
  owner.timer = setTimeout(() => {
    if (active !== owner) return
    retire()?.close()
    start(owner.root, owner.retries + 1)
  }, RESTART_DELAY_MS).unref()
}

function open(owner: ActiveWatch): Source {
  return openSource(owner.root, (kind, name) => {
    if (active !== owner) return
    pending.push({ kind, path: joinPath(owner.root, name) }, owner.reads, () => active === owner)
    flushTimer ??= setTimeout(() => { flush(owner) }, DEBOUNCE_MS)
  }, (err) => { failed(owner, err) })
}

function flush(owner: ActiveWatch): void {
  const batch = pending
  pending = new WatchBatch()
  flushTimer = null
  const current = () => active === owner
  const ready = batch.resolve(owner.reads, current)
  owner.queue = owner.queue.then(async () => {
    const events = await ready
    if (current() && events.length) deliver(events)
  }).catch((err: unknown) => { console.error("fs/watcher batch failed", err) })
}

function deliver(events: FsEvent[]): void {
  for (const sink of sinks) {
    try { sink(events) } catch (err) { console.error("fs/watcher delivery failed", err) }
  }
}