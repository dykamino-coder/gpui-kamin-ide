//! Keep exact recovery copies. Never include parser diagnostics or file contents in notices.
import { createHash, randomUUID } from "node:crypto"
import { copyFileSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync, constants } from "node:fs"
import { basename, dirname, join } from "node:path"

export type Fields = Record<string, unknown>
export type Repair = (fields: Fields, invalid: () => void) => void
export const record = (v: unknown): v is Fields => v !== null && typeof v === "object" && !Array.isArray(v)

let publish: ((channel: string, payload: unknown) => void) | undefined
export function setStoreReporter(fn: typeof publish): void { publish = fn }

export function notice(path: string, reason: string): void {
  console.warn(`JsonStore: ${path} — ${reason}`)
  publish?.("kamin:notification:show", {
    id: `storage:${path}`, title: "KaminIDE", severity: "warning", message: `${path} — ${reason}`,
  })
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
  const fallback = prior && parse(prior, repair)
  const restored = fallback && !fallback.damaged ? fallback.parsed : undefined
  const source = restored ? `Restored from ${previous ?? ""}.` : "Loaded only valid entries."
  const destination = backup ? `Check the damaged file copy at ${backup} for missing data.` : "Could not verify a backup. Changes are in memory only. Copy your work before restarting and check disk access."
  notice(path, `${source} ${destination}`)
  return { fields: current?.parsed ?? restored ?? {}, good: false, memoryOnly: !backup }
}

// Linking the old inode before atomic replacement avoids copying a large index.
// This short publication step also runs in the synchronous exit path.
export function retainPrevious(path: string, previous: string): void {
  const temp = `${previous}.${randomUUID()}`
  try { linkSync(path, temp) }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") throw err
    copyFileSync(path, temp, constants.COPYFILE_EXCL)
  }
  try { renameSync(temp, previous) }
  finally { rmSync(temp, { force: true }) }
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
