//! Keep exact recovery copies. Never include parser diagnostics or file contents in notices.
import { createHash, randomUUID } from "node:crypto"
import { copyFileSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, constants } from "node:fs"
import { copyFile, link, lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { renameWithRetry, renameWithRetrySync } from "./rename.js"

export type Fields = Record<string, unknown>
export type Repair = (fields: Fields, invalid: () => void) => void
export const record = (v: unknown): v is Fields => v !== null && typeof v === "object" && !Array.isArray(v)

let publish: ((channel: string, payload: unknown) => void) | undefined
export function setStoreReporter(fn: typeof publish): void { publish = fn }

// What a person loses with each file. The path alone says nothing to them.
const CONTENTS: Record<string, string> = {
  sessions: "Projects and sessions", config: "Settings", "app-prefs": "App preferences",
  workspace: "Open folder", "global-state": "Extension data", "workspace-state": "Extension data",
  "webview-view-states": "Drafts", secrets: "Extension secrets", "webview-panels": "Open panels",
}

/** The toast shows the first lines only: what happened first, paths last. A notice
 *  about lost data waits until it is closed. */
export function notice(path: string, state: string, message: string, sticky = false): void {
  console.warn(`JsonStore: ${path} — ${state}. ${message}`)
  publish?.("kamin:notification:show", {
    id: `storage:${path}`, title: `${CONTENTS[basename(path, ".json")] ?? "KaminADE data"}: ${state}`,
    severity: "warning", message, sticky,
  })
}

export function dismissNotice(path: string): void {
  publish?.("kamin:notification:dismiss", { id: `storage:${path}` })
}

function parse(bytes: Buffer, repair?: Repair) {
  let parsed: unknown
  try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) }
  catch { return undefined }
  if (!record(parsed)) return undefined
  let damaged = false
  repair?.(parsed, () => { damaged = true })
  return { parsed, damaged }
}

function preserve(path: string, bytes: Buffer) {
  const hash = createHash("sha256").update(bytes).digest("hex")
  const backup = `${path}.${hash}.corrupt`
  try {
    try {
      writeFileSync(backup, bytes, { flag: "wx", mode: 0o600, flush: true })
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") return undefined
    }
    return readFileSync(backup).equals(bytes) ? backup : undefined
  } catch { return undefined }
}

function read(path: string) {
  try { return readFileSync(path) }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT" || lstatSync(path, { throwIfNoEntry: false })) throw err
    return undefined
  }
}

export function recover(path: string, previous: string | undefined, repair?: Repair) {
  const bytes = read(path)
  if (!bytes) {
    mkdirSync(dirname(path), { recursive: true })
    return { fields: {}, good: false, memoryOnly: false }
  }
  const current = parse(bytes, repair)
  if (current && !current.damaged) return { fields: current.parsed, good: true, memoryOnly: false }
  const backup = preserve(path, bytes)
  const prior = !current && previous ? read(previous) : undefined
  return repaired(path, current, backup, prior, repair)
}

function repaired(path: string, current: ReturnType<typeof parse>, backup: string | undefined, prior: Buffer | undefined, repair?: Repair) {
  const fallback = prior && parse(prior, repair)
  const restored = fallback && !fallback.damaged ? fallback.parsed : undefined
  const [state, source] = restored
    ? ["restored", "The file was damaged. The previous save is in use, so the latest changes can be missing."]
    : current ? ["partly restored", "The file was damaged. Everything that could be read is in use."]
      : ["could not be read", "The file was damaged and has no earlier save. KaminADE starts without this data."]
  notice(path, state, `${source}\n${backup ? `Damaged file: ${backup}` : "Changes are not saved now, because the damaged file could not be copied. Check access to the disk and restart KaminADE."}`, true)
  return { fields: current?.parsed ?? restored ?? {}, good: false, memoryOnly: !backup }
}

async function readLater(path: string): Promise<Buffer | undefined> {
  try { return await readFile(path) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    // A dangling link is not a missing store.
    try { await lstat(path) }
    catch (statError) {
      if ((statError as NodeJS.ErrnoException).code === "ENOENT") return undefined
      throw statError
    }
    throw error
  }
}

/** Boot has already returned. A retry of a busy profile must not freeze the
 * other services, even when the file finally opens but turns out damaged. */
export async function recoverLater(path: string, previous: string | undefined, repair?: Repair) {
  const bytes = await readLater(path)
  if (!bytes) {
    await mkdir(dirname(path), { recursive: true })
    return { fields: {}, good: false, memoryOnly: false }
  }
  const current = parse(bytes, repair)
  if (current && !current.damaged) return { fields: current.parsed, good: true, memoryOnly: false }
  const target = `${path}.${createHash("sha256").update(bytes).digest("hex")}.corrupt`
  let backup: string | undefined
  try {
    try { await writeFile(target, bytes, { flag: "wx", mode: 0o600, flush: true }) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error }
    if ((await readFile(target)).equals(bytes)) backup = target
  } catch { /* Keep the damaged original intact in memory-only mode. */ }
  const prior = !current && previous ? await readLater(previous) : undefined
  return repaired(path, current, backup, prior, repair)
}

// Linking the old inode before atomic replacement avoids copying a large index.
// This short publication step also runs in the synchronous exit path.
export function retainPrevious(path: string, previous: string, mode: "live" | "exit" = "live"): void {
  const temp = `${previous}.${randomUUID()}`
  try { linkSync(path, temp) }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") throw err
    copyFileSync(path, temp, constants.COPYFILE_EXCL)
  }
  try { renameWithRetrySync(temp, previous, mode) }
  finally { rmSync(temp, { force: true }) }
}

export async function retainPreviousAsync(path: string, previous: string): Promise<void> {
  const temp = `${previous}.${randomUUID()}`
  try { await link(path, temp) }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") throw err
    await copyFile(path, temp, constants.COPYFILE_EXCL)
  }
  // On POSIX rename can succeed without consuming a second link to the same inode.
  try { await renameWithRetry(temp, previous) }
  finally { await rm(temp, { force: true }) }
}

const HOUR_MS = 3_600_000
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export function cleanStoreTemps(path: string): void {
  const dir = dirname(path)
  const prefix = `${basename(path)}.`
  try {
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(prefix)) continue
      const suffix = name.slice(prefix.length)
      const id = suffix.startsWith("previous.") ? suffix.slice("previous.".length)
        : suffix.endsWith(".tmp") ? suffix.slice(0, -".tmp".length) : ""
      if (!uuid.test(id)) continue
      const file = join(dir, name)
      try {
        const stat = lstatSync(file)
        if (stat.isFile() && Date.now() - stat.mtimeMs > HOUR_MS) rmSync(file)
      } catch { /* Another process can still own the file. */ }
    }
  } catch { /* Missing or inaccessible directory. Recovery handles reads. */ }
}
