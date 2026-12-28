import { readdir, lstat } from "node:fs/promises"
import { join, relative, sep } from "node:path"
import { LocalMetadata } from "../../../extensions/claude-bridge/packages/host/local-metadata.js"
import type { IndexedFile } from "./file-index.js"
import { isProfileSizedRoot } from "./profile-root.js"

export const IGNORED_DIRS = new Set([
  ".git", ".svn", ".hg", "node_modules", "dist", "out", "build",
  ".next", ".turbo", ".cache", "coverage", ".kaminide-index",
])
export const IGNORED_FILE_EXT = new Set([
  ".lock", ".log",
])
// Корень размером с профиль пользователя: обход без границ занимал ~8 с CPU в
// процессе хоста, и на это время вставали ВСЕ его ответы — «панелей нет»,
// «0 active», данные страниц через десятки секунд (замер: 16 блоков цикла по
// 400-670 мс подряд с 1.1 с до 8 с от старта).
export const PROFILE_DIRS = new Set([
  "appdata", "application data", "start menu", "recent", "ntuser.dat",
  "$recycle.bin", "windows", "programdata", "onedrive", "dropbox",
  "google drive", "yandexdisk", "searches", "contacts", "links",
  "saved games", "3d objects", "favorites", "cookies", "printhood",
  "nethood", "sendto", "templates", "local settings",
])
/** Профильный корень индексируем НЕГЛУБОКО: дальше живут кеши и мусор.
 *  Детект общий с вотчером (profile-root.ts) — раньше правила расходились. */
const PROFILE_ROOT_DEPTH = 4

// Keep unrelated RPC reads responsive and avoid one promise per file in a huge folder.
const STAT_BATCH = 16

export function indexable(rel: string, directory = false): boolean {
  const parts = rel.split("/")
  return !parts.some(part => IGNORED_DIRS.has(part)) && (directory || !IGNORED_FILE_EXT.has(extOf(rel)))
}

function rememberFailure(unreadable: Set<string>, rel: string, err: unknown): void {
  const code = (err as NodeJS.ErrnoException).code
  if (code !== "ENOENT" && code !== "ENOTDIR") unreadable.add(rel)
}

export async function inspectFile(
  abs: string, rel: string, io?: LocalMetadata, unreadable?: Set<string>,
): Promise<IndexedFile | null> {
  try {
    const info = io ? await io.stat(abs, false) : await lstat(abs)
    return info.isFile() ? { rel, abs, size: info.size, mtimeMs: info.mtimeMs } : null
  } catch (err) {
    if (unreadable) rememberFailure(unreadable, rel, err)
    return null
  }
}

export async function walk(
  root: string, current: () => boolean, start = root, previous?: readonly IndexedFile[],
): Promise<IndexedFile[]> {
  const unreadable = previous && new Set<string>()
  const out: IndexedFile[] = []
  const profile = isProfileSizedRoot(root)
  const stack = [{ dir: start, depth: 0 }]
  const io = process.platform === "linux" ? new LocalMetadata() : undefined
  if (io) await io.enableLocal(start)
  const batch: Promise<IndexedFile | null>[] = []
  async function flush(): Promise<void> {
    for (const f of await Promise.all(batch)) if (f) out.push(f)
    batch.length = 0
  }
  while (stack.length && current()) {
    const top = stack.pop()
    if (!top) continue
    let entries
    try { entries = await readdir(top.dir, { withFileTypes: true }) } catch (err) {
      if (unreadable) rememberFailure(unreadable, toPosix(relative(root, top.dir)), err)
      continue
    }
    for (const e of entries) {
      if (!current()) return []
      if (IGNORED_DIRS.has(e.name) || (profile && PROFILE_DIRS.has(e.name.toLowerCase()))) continue
      const abs = join(top.dir, e.name)
      if (e.isDirectory()) {
        if (!profile || top.depth < PROFILE_ROOT_DEPTH) stack.push({ dir: abs, depth: top.depth + 1 })
      } else if (e.isFile() && !IGNORED_FILE_EXT.has(extOf(e.name))) {
        if (io && batch.length === 0) await io.beginBatch()
        batch.push(inspectFile(abs, toPosix(relative(root, abs)), io, unreadable))
        if (batch.length >= STAT_BATCH) await flush()
      }
    }
  }
  await flush()
  if (!current()) return []
  // A locked subtree is unknown. Keep the same objects so reconciliation
  // invalidates these paths without telling extensions they were deleted.
  if (previous && unreadable?.size) {
    for (const file of previous) {
      let path = file.rel
      while (!unreadable.has(path) && path) {
        const slash = path.lastIndexOf("/")
        path = slash < 0 ? "" : path.slice(0, slash)
      }
      if (unreadable.has(path)) out.push(file)
    }
  }
  out.sort((a, b) => a.rel.localeCompare(b.rel))
  return out
}

function extOf(name: string): string {
  const i = name.lastIndexOf(".")
  return i >= 0 ? name.slice(i).toLowerCase() : ""
}

export function toPosix(p: string): string {
  return p.split(sep).join("/")
}
