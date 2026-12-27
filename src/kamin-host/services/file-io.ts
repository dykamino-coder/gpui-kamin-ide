// The disk as `vscode.workspace.fs` of an extension sees it. The extension host
// is a process of its own and reaches these over RPC.

import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import type { Stats } from "node:fs"
import { readFile, open, unlink, link, mkdtemp, realpath, readlink, readdir, stat, lstat, mkdir, rm, rmdir, cp } from "node:fs/promises"
import { dirname, join, normalize, relative, resolve, sep } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { promisify } from "node:util"
import { renameWithRetry, RETRY_DELAYS_MS } from "../rename.js"

const execFileAsync = promisify(execFile)

export interface DirEntry {
  name: string
  /** Absolute path, normalised by `path.normalize`. */
  path: string
  type: "file" | "dir" | "symlink" | "other"
  size: number
  /** UNIX epoch ms — used for cache invalidation on next launch. */
  mtimeMs: number
}

const compareEntryNames = new Intl.Collator(undefined, { sensitivity: "base" }).compare

export async function listDir(absPath: string): Promise<DirEntry[]> {
  const entries = await readdir(absPath, { withFileTypes: true })
  const out: DirEntry[] = []
  for (const e of entries) {
    const childPath = join(absPath, e.name)
    let s
    try { s = await stat(childPath) } catch { continue } // unstattable entry (perms/race) → skip
    out.push({
      name: e.name,
      path: normalize(childPath),
      type: e.isDirectory() ? "dir" : e.isFile() ? "file" : e.isSymbolicLink() ? "symlink" : "other",
      size: s.size,
      mtimeMs: s.mtimeMs,
    })
  }
  out.sort((a, b) => {
    const kindOrder = Number(b.type === "dir") - Number(a.type === "dir")
    return kindOrder || compareEntryNames(a.name, b.name)
  })
  return out
}

/** Windows extended-length prefix `\\?\` — bypasses Win32 name parsing so
 *  reserved device names (nul, con, aux, com1…) and >260-char paths can be
 *  addressed. No-op off Windows / if already prefixed. Requires an absolute
 *  backslash path (host paths are `path.normalize`d, so they qualify). */
function winExtended(p: string): string {
  if (process.platform !== "win32" || p.startsWith("\\\\?\\")) return p
  if (p.startsWith("\\\\")) return `\\\\?\\UNC\\${p.slice(2)}`
  return `\\\\?\\${p}`
}

/** Delete a path PERMANENTLY. `recursive` defaults to true. With
 *  `recursive: false` — vscode's `workspace.fs.delete` default — a file or EMPTY directory is removed but a
 *  non-empty directory throws (ENOTEMPTY), matching VS Code. Uses the `\\?\`
 *  prefix so it can also remove reserved-name files the Recycle Bin can't take. */
export async function deletePath(absPath: string, recursive = true): Promise<void> {
  const p = winExtended(absPath)
  if (recursive) { await rm(p, { recursive: true, force: true }); return }
  const st = await lstat(p).catch(() => null)
  if (st?.isDirectory()) await rmdir(p)
  else await rm(p, { force: true })
}

/** Move a path to the OS Recycle Bin (Windows) so the user can restore it —
 *  unlike the permanent `deletePath`. Uses the VB FileSystem helper; the whole
 *  subtree recycles for a directory.
 *  security: the path is passed via an ENV var (read as `$env:KAMIN_TRASH_PATH`)
 *  rather than interpolated into the script, so no string-escaping is needed and
 *  the path can never break out of the literal into executable PowerShell. */
export async function trashPath(absPath: string, recursive = false): Promise<void> {
  const s = await lstat(absPath)
  if (s.isSymbolicLink()) throw new Error("Cannot safely recycle a link")
  if (s.isDirectory() && !recursive && (await readdir(absPath)).length) {
    throw Object.assign(new Error("Directory not empty"), { code: "ENOTEMPTY" })
  }
  const method = s.isDirectory() ? "DeleteDirectory" : "DeleteFile"
  const script = `$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::${method}($env:KAMIN_TRASH_PATH,'OnlyErrorDialogs','SendToRecycleBin')`
  await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    windowsHide: true,
    env: { ...process.env, KAMIN_TRASH_PATH: absPath },
  })
}

/** Keep a displaced directory in an exclusively owned sibling until commit. */
async function replaceDirectory(src: string, dst: string, source: Stats, target: Stats): Promise<void> {
  const stage = await mkdtemp(join(dirname(dst), ".kamin-replace-"))
  const saved = join(stage, "original")
  try {
    await renameWithRetry(dst, saved, { source: target, target: null })
  } catch (err) {
    await rmdir(stage).catch(() => undefined)
    throw err
  }
  try {
    await renameWithRetry(src, dst, { source, target: null })
  } catch (err) {
    try {
      // Do not replace a new occupant that arrived during publication.
      const vacant = await lstat(dst).then(() => false, (failure: unknown) =>
        (failure as NodeJS.ErrnoException).code === "ENOENT")
      if (!vacant) throw new Error("destination occupied", { cause: err })
      await renameWithRetry(saved, dst, { source: target, target: null })
    } catch (rollbackError) {
      const failure = new Error(`Rename failed. Recover the original from ${saved}`, { cause: err })
      throw Object.assign(failure, { code: "ROLLBACK_FAILED", rollbackError })
    }
    await rmdir(stage).catch(() => undefined)
    throw err
  }
  // The move has committed. A scanner holding the backup cannot undo it.
  for (const ms of [0, ...RETRY_DELAYS_MS]) {
    if (ms) await delay(ms)
    try {
      await rm(saved, { recursive: true, force: true })
      await rmdir(stage)
      return
    } catch (err) { if ((err as NodeJS.ErrnoException).code === "ENOENT") return }
  }
  console.warn(`Move completed. Could not remove backup directory ${stage}`)
}

async function targetsDestination(src: string, dst: string): Promise<boolean> {
  const linkText = await readlink(src)
  const destination = await realpath(dst).catch(() => dst)
  for (const parent of [dirname(src), dirname(dst)]) {
    const path = resolve(parent, linkText)
    const target = await realpath(path).catch(() => path)
    if (relative(path, dst) === "" || relative(target, destination) === "") return true
  }
  return false
}
export async function movePath(srcAbs: string, dstAbs: string, overwrite = true): Promise<void> {
  const src = resolve(srcAbs)
  const dst = resolve(dstAbs)
  const source = await lstat(src)
  if (src === dst) return
  const target = await lstat(dst).catch((err: unknown) => {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null
    throw err
  })
  const same = target && source.ino !== 0 && source.dev === target.dev && source.ino === target.ino
  if (target && !same && !overwrite) {
    throw Object.assign(new Error(`EEXIST: target exists, rename '${src}' -> '${dst}'`), { code: "EEXIST" })
  }
  const key = (path: string) => process.platform === "win32" ? path.toLowerCase() : path
  if (key(dst).startsWith(key(src) + sep) || key(src).startsWith(key(dst) + sep)) {
    throw new Error("Cannot move a path into or over its own tree")
  }
  if (source.isSymbolicLink() && target && !same && await targetsDestination(src, dst)) {
    throw new Error("Cannot replace a symbolic link's own target")
  }
  if (target?.isDirectory() && !same) {
    if (!source.isDirectory() && !source.isSymbolicLink()) throw new Error("Cannot replace a directory with a file")
    await replaceDirectory(src, dst, source, target)
    return
  }
  await mkdir(dirname(dst), { recursive: true })
  await renameWithRetry(src, dst, { source, target })
}

interface FileStatInfo {
  type: "file" | "dir" | "symlink" | "other"
  size: number
  ctimeMs: number
  mtimeMs: number
}

/** Stat one path — shape feeds VS Code's `FileStat` (numeric fields). */
export async function statPath(absPath: string): Promise<FileStatInfo> {
  const s = await stat(absPath)
  return {
    type: s.isDirectory() ? "dir" : s.isFile() ? "file" : s.isSymbolicLink() ? "symlink" : "other",
    size: s.size,
    ctimeMs: s.ctimeMs,
    mtimeMs: s.mtimeMs,
  }
}

/** Raw bytes — for `workspace.fs.readFile` (returns Uint8Array). */
export async function readBytes(absPath: string): Promise<Uint8Array> {
  return new Uint8Array(await readFile(absPath))
}

async function writeExclusive(path: string, data: Uint8Array): Promise<void> {
  const handle = await open(path, "wx")
  try {
    try {
      await handle.writeFile(data)
      await handle.sync()
    } finally {
      await handle.close()
    }
  } catch (err) {
    await unlink(path).catch(() => undefined)
    throw err
  }
}

/** Publish by rename or exclusive link. FAT and some shares lack hard links. */
export async function writeBytes(absPath: string, data: Uint8Array, overwrite = true): Promise<void> {
  await mkdir(dirname(absPath), { recursive: true })
  const tmp = join(dirname(absPath), `.kamin-${randomUUID()}.tmp`)
  await writeExclusive(tmp, data)
  try {
    if (overwrite) {
      await renameWithRetry(tmp, absPath)
      return
    }
    try { await link(tmp, absPath) }
    catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (!["ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes(code ?? "")) throw err
      await writeExclusive(absPath, data)
    }
  } catch (err) {
    await unlink(tmp).catch(() => undefined)
    throw err
  }
  await unlink(tmp)
}

/** Create a directory (recursive) — `workspace.fs.createDirectory`. */
export async function makeDir(absPath: string): Promise<void> {
  await mkdir(absPath, { recursive: true })
}

/** Copy a file/dir — `workspace.fs.copy`. */
export async function copyPath(srcAbs: string, dstAbs: string, overwrite: boolean): Promise<void> {
  await mkdir(dirname(dstAbs), { recursive: true })
  await cp(srcAbs, dstAbs, { recursive: true, force: overwrite, errorOnExist: !overwrite })
}
