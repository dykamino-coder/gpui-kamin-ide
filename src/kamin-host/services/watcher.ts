// Filesystem watcher. Windows uses ONE native recursive `fs.watch` on the
// workspace root; other platforms (and `KAMIN_WATCHER=chokidar`) keep the
// chokidar wrapper.
//
// WHY the split: chokidar (non-Darwin) plants an fs.watch handle on EVERY
// file and directory it walks. On a real workspace that is thousands of
// native watcher starts executed synchronously on the host's event loop —
// a CPU profile showed 17.7s inside `FSWatcher.start` (chokidar handler.js
// `_handleFile`), i.e. the 4-7s loop stalls that starved every webview RPC
// at boot ("Restoring…" forever, empty palette). With endpoint protection,
// each handle costs extra. One recursive watcher is what VS Code ships
// on Windows; the historical "recursive drops events under load" concern is
// covered by the tree reading on demand and the index rescanning on gaps.

import * as nodeFs from "node:fs"
import { join as joinPath, relative } from "node:path"
import type { FSWatcher } from "chokidar"
import { isProfileSizedRoot } from "./profile-root.js"

export interface FsEvent {
  kind: "add" | "change" | "unlink" | "addDir" | "unlinkDir"
  /** Absolute, normalised. */
  path: string
}

const DEBOUNCE_MS = 80                 // Rider-ish; balances ui freshness vs spam.
const STABILITY_MS = 100               // Only emit ADD after the file has stopped growing.
const POLL_FALLBACK_INTERVAL_MS = 200  // Network drives only — chokidar handles local with native events.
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
  watcher?: FSWatcher | nodeFs.FSWatcher
  timer?: NodeJS.Timeout
  root: string
  retries: number
}

type SinkFn = (batch: FsEvent[]) => void
let active: ActiveWatch | null = null
const WATCHER_RESTART_DELAY_MS = 5000
const WATCHER_RESTART_MAX = 5

function onWatchError(owner: ActiveWatch, err: unknown): void {
  if (active !== owner || owner.timer) return
  const code = (err as NodeJS.ErrnoException | null)?.code
  if (owner.watcher && (code === "EPERM" || code === "EACCES" || code === "ENOENT")) return
  console.warn("fs/watcher error:", err)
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

let pending: FsEvent[] = []
let flushTimer: ReturnType<typeof setTimeout> | null = null
let rendererSink: SinkFn | null = null
let indexSink: SinkFn | null = null
// Fan-out sinks for vscode FileSystemWatchers (B1b). Unlike the two
// fixed sinks above there can be many (one per extension watcher), so
// they live in a Set with per-listener unsubscribe.
const eventSinks = new Set<SinkFn>()

/** Batches forwarded to the renderer (via the shell transport). */
export function setRendererSink(fn: SinkFn | null): void {
  rendererSink = fn
}

/** In-process consumer — the file-index updates its in-memory state in
 *  lock-step with the renderer's tree refresh (same tick, no RPC). */
export function setIndexSink(fn: SinkFn | null): void {
  indexSink = fn
}

/** Subscribe to fs-event batches (backs `vscode.workspace.createFile
 *  SystemWatcher`). Returns an unsubscribe. Many may be active at once. */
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
  const owner: ActiveWatch = { root, retries }
  active = owner
  const start = (): void => {
    delete owner.timer
    if (active === owner) void attach(owner).catch((err: unknown) => { onWatchError(owner, err) })
  }
  if (delayMs === 0) start()
  else {
    owner.timer = setTimeout(start, delayMs)
    owner.timer.unref()
  }
}

async function attach(owner: ActiveWatch): Promise<void> {
  const { root } = owner
  if (process.platform === "win32" && process.env.KAMIN_WATCHER !== "chokidar") {
    owner.watcher = watchRecursiveWin(owner)
    return
  }
  const { watch } = await import("chokidar")
  if (active !== owner) return
  const watcher = watch(root, {
    ignoreInitial: true,
    ignored: (file) => ignored(relative(root, file)),
    awaitWriteFinish: { stabilityThreshold: STABILITY_MS, pollInterval: 50 },
    interval: POLL_FALLBACK_INTERVAL_MS,
    followSymlinks: false,
  })
  owner.watcher = watcher
  for (const kind of ["add", "change", "unlink", "addDir", "unlinkDir"] as const) {
    watcher.on(kind, (path: string) => {
      if (active === owner) enqueue({ kind, path })
    })
  }
  watcher.on("error", (err: unknown) => { onWatchError(owner, err) })
}

export function stopWorkspaceWatch(): void {
  const old = active
  if (!old) return
  active = null
  clearTimeout(old.timer)
  void old.watcher?.close()
  pending = []
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null }
}

/** Один нативный рекурсивный вотчер на всё дерево (Windows). Тип события
 *  восстанавливаем stat'ом: rename+существует → add/addDir, rename+нет →
 *  unlink (+unlinkDir — из события не отличить, потребители дешёво терпят
 *  оба), change по файлу → change. Игноры — те же паттерны, вручную. */
function watchRecursiveWin(owner: ActiveWatch): nodeFs.FSWatcher {
  const { root } = owner
  const w = nodeFs.watch(root, { recursive: true }, (eventType, filename) => {
    if (!filename || active !== owner || ignored(filename)) return
    const full = joinPath(root, filename)
    let st: nodeFs.Stats | null = null
    try { st = nodeFs.statSync(full) } catch { /* удалён */ }
    if (eventType === "rename") {
      if (st) enqueue({ kind: st.isDirectory() ? "addDir" : "add", path: full })
      else {
        enqueue({ kind: "unlink", path: full })
        enqueue({ kind: "unlinkDir", path: full })
      }
      return
    }
    if (st && !st.isDirectory()) enqueue({ kind: "change", path: full })
  })
  w.on("error", (err: unknown) => { onWatchError(owner, err) })
  return w
}

function enqueue(ev: FsEvent): void {
  pending.push(ev)
  if (flushTimer) return
  flushTimer = setTimeout(() => {
    const batch = pending
    pending = []
    flushTimer = null
    if (indexSink) indexSink(batch)
    if (rendererSink) rendererSink(batch)
    for (const sink of eventSinks) sink(batch)
  }, DEBOUNCE_MS)
}
