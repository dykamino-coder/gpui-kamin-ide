// In-memory index of every file in the open workspace folder.
// Powers Quick Open (Ctrl+P), Find in Files (Ctrl+Shift+F) and the
// File Tree's flat scopes. Persistent cache lives under the LOCAL app data dir
// (rebuildable + tens of MB, so it must not ride the roaming profile):
// `<cacheDir>/.kaminide-index/<hash>/files.tsv`.

import { isAbsolute, relative } from "node:path"
import * as v8 from "node:v8"
import { runInNewContext } from "node:vm"
import { CACHE_FILE, cacheDirFor, loadCache, saveCache } from "./index-cache.js"
import { changedFiles } from "./index-changes.js"
import { indexable, inspectFile, toPosix, walk } from "./index-walk.js"
import type { IndexEvent } from "./watch-batch.js"
import type { FsEvent } from "./watcher.js"

export { initIndexCacheDir } from "./index-cache.js"

export interface IndexedFile {
  /** Workspace-relative POSIX path — stable across OSes for cache. */
  rel: string
  /** Absolute, OS-specific. */
  abs: string
  size: number
  mtimeMs: number
}

const LARGE_WALK = 10_000
let currentRoot: string | null = null
let files: IndexedFile[] = []
const byRel = new Map<string, number>() // rel → array index
let initial: Promise<readonly IndexedFile[]> | null = null
let refresh: Promise<void> | null = null
let indexGeneration = 0
let indexed = false
let walkedListener: ((generation: number, recoveredRoot?: string) => void) | undefined

export function setWalkListener(listener: typeof walkedListener): void { walkedListener = listener }

export function pendingWalk(): number | undefined {
  return !indexed && (initial || refresh) ? indexGeneration : undefined
}

export function hasWalkedIndex(): boolean { return indexed }

export function getIndexGeneration(): number { return indexGeneration }

/** Returns a hot snapshot the renderer can iterate. Same object the
 *  search functions walk — callers must NOT mutate. */
export function getIndex(): readonly IndexedFile[] {
  return files
}

/** Build / load index for a workspace root. Tries cache first, falls
 *  back to a full walk. Always writes the cache after a fresh walk. */
export async function ensureIndex(root: string): Promise<readonly IndexedFile[]> {
  if (currentRoot === root) {
    if (initial) return await initial
    if (files.length || refresh) return files
  }
  clearIndex()
  currentRoot = root
  const gen = indexGeneration
  initial = loadIndex(root, gen)
  try { return await initial }
  finally { if (gen === indexGeneration) initial = null }
}

async function loadIndex(root: string, gen: number): Promise<readonly IndexedFile[]> {
  const cache = await loadCache(root, () => gen === indexGeneration)
  // A newer ensureIndex (user switched folder mid-walk) took over — don't clobber
  // its index with this stale root's result, or Ctrl+P/search would serve the
  // wrong project until the folder changes again.
  if (gen !== indexGeneration) return files
  if (cache) {
    files = cache
    // Only applyBatch uses byRel, and it waits for refresh. Avoid building
    // a second temporary map of all cached paths on the startup path.
    // The on-disk cache is a snapshot from a prior launch — files added/deleted
    // while the app was closed are stale (deleted files linger in Ctrl+P; new
    // files never appear + can't trigger workspaceContains activation). Refresh
    // from a real walk in the BACKGROUND so results are instant AND converge to
    // truth without blocking this call.
    refresh = rebuild(root, gen).catch(() => {
      if (gen === indexGeneration) rebuildKey()
    }).finally(() => {
      if (gen === indexGeneration) refresh = null
    })
    return files
  }
  await rebuild(root, gen)
  return files
}

async function rebuild(root: string, gen: number): Promise<void> {
  const walked = await walk(root, () => gen === indexGeneration)
  if (gen !== indexGeneration) return
  indexed = true
  files = walked
  rebuildKey()
  walkedListener?.(gen)
  await saveCache(root, walked, () => gen === indexGeneration).catch(() => { /* non-fatal */ })
  if (gen === indexGeneration && walked.length >= LARGE_WALK) fullGcAfterWalk()
}

/** Полный GC сразу после обхода. Обход профильного корня (202K файлов)
 *  оставляет в old-space сотни MB короткоживущего мусора (dirent'ы, строки,
 *  промисы), и без аллокационного давления V8 не собирает его ЧАСАМИ — RSS
 *  хоста висел на ~800MB при 74MB живых объектов (замер #74: принудительный
 *  GC вернул 806→214MB). GC — оптимизация: любой сбой молча игнорируется. */
function fullGcAfterWalk(): void {
  try {
    const g = (globalThis as { gc?: () => void }).gc
    if (g) { g(); return }
    // Без флага запуска `--expose-gc`: включаем его на лету только на время
    // одного вызова (документированный трюк setFlagsFromString+vm).
    v8.setFlagsFromString("--expose-gc")
    try {
      (runInNewContext("gc") as () => void)()
    } finally {
      v8.setFlagsFromString("--no-expose-gc")
    }
  } catch { /* не обязанность */ }
}

/** Reset index when the user closes the workspace folder. */
export function clearIndex(): void {
  indexed = false
  indexGeneration++
  initial = null
  refresh = null
  indexQueue = Promise.resolve()
  currentRoot = null
  files = []
  byRel.clear()
}

// Serialize batches after the initial scan and any background cache refresh.
let indexQueue: Promise<void> = Promise.resolve()

export function applyFsEventBatch(batch: readonly IndexEvent[]): Promise<void> {
  if (!batch.length) return indexQueue
  return enqueue((root, current) => applyBatch(root, batch, current))
}

function enqueue(work: (root: string, current: () => boolean) => Promise<void>): Promise<void> {
  const root = currentRoot
  if (!root) return indexQueue
  const gen = indexGeneration
  const current = (): boolean => gen === indexGeneration
  indexQueue = indexQueue.then(async () => {
    if (!current()) return
    await initial
    if (!current()) return
    await refresh
    if (current()) await work(root, current)
  }).catch((err: unknown) => { console.error("File index update failed", err) })
  return indexQueue
}

/** Reconcile a lost batch behind startup, cache refresh and earlier named events.
 * The watcher publishes only the differences, after the complete index is visible. */
export async function recoverIndex(folder: string, active: () => boolean): Promise<FsEvent[] | undefined> {
  let recovered: FsEvent[] | undefined
  await enqueue(async (root, current) => {
    const valid = () => current() && active()
    if (root !== folder || !valid()) return
    const next = await walk(root, valid, root, files)
    if (!valid()) return
    await saveCache(root, next, valid).catch(() => { /* The disk cache is optional. */ })
    if (!valid()) return
    recovered = changedFiles(files, byRel, next)
    indexed = true
    files = next
    rebuildKey()
    walkedListener?.(indexGeneration, root)
  })
  return recovered
}

// Windows reports an unlinkDir alongside each unlink. Check ancestors in
// path-depth time instead of comparing every indexed file with every deletion.
function removed(rel: string, dirs: Map<string, number>, since = -1): boolean {
  for (let i = rel.indexOf("/"); i >= 0; i = rel.indexOf("/", i + 1)) {
    if ((dirs.get(rel.slice(0, i)) ?? -1) > since) return true
  }
  return false
}

async function applyBatch(root: string, batch: readonly IndexEvent[], current: () => boolean): Promise<void> {
  const intent = new Map<string, { file: IndexedFile | null; order: number }>()
  const dirs = new Map<string, number>()
  let deletion = false
  for (const [order, ev] of batch.entries()) {
    if (!current()) return
    const rel = toPosix(relative(root, ev.path))
    if (!rel || rel === ".." || rel.startsWith("../") || isAbsolute(rel)) continue
    if (ev.kind === "unlink" || ev.kind === "unlinkDir") {
      deletion = true
      if (ev.kind === "unlinkDir") dirs.set(rel, order)
      intent.set(rel, { file: null, order })
    } else if (ev.kind === "addDir") {
      if (!indexable(rel, true)) continue
      for (const file of await walk(root, current, ev.path)) intent.set(file.rel, { file, order })
    } else if (indexable(rel)) {
      const file = ev.file === undefined ? await inspectFile(ev.path, rel)
        : ev.file && { ...ev.file, abs: ev.path, rel }
      if (!file) deletion = true
      intent.set(rel, { file, order })
    }
  }
  if (!current()) return
  if (deletion) {
    files = files.filter(f => intent.get(f.rel)?.file !== null && !removed(f.rel, dirs))
    rebuildKey()
  }
  for (const { file, order } of intent.values()) {
    if (file && !removed(file.rel, dirs, order)) upsert(file)
  }
}

// ─── Mutation helpers ───────────────────────────────────────────────

function rebuildKey(): void {
  byRel.clear()
  for (let i = 0; i < files.length; i += 1) {
    const f = files[i]
    if (f) byRel.set(f.rel, i)
  }
}

function upsert(f: IndexedFile): void {
  const idx = byRel.get(f.rel)
  if (idx !== undefined) {
    files[idx] = f
  } else {
    byRel.set(f.rel, files.length)
    files.push(f)
  }
}

/** Cache internals, exposed for the format test only. The on-disk shape is what
 *  a wrong change breaks silently — a bad `abs` reconstruction hands out paths
 *  that resolve nowhere — so it is worth pinning. */
export const __testing = { loadCache, saveCache, cacheDirFor, CACHE_FILE }
