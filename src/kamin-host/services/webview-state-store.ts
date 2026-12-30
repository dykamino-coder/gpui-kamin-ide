// Per-owner form archive: reading one project never retains every project's
// snapshots in the host's JsonStore. Only successfully written files may evict RAM.
// A snapshot whose owner went away but whose file could not be deleted gets a
// tombstone beside it: it is never read again, and each later read or save of
// that key retries the delete, so a re-enabled owner does not get the old draft.
import { createHash, randomUUID } from "node:crypto"
import { mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs"
import { mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { ViewOwnerKey } from "../../exthost/api/webview-key.js"
import { renameWithRetry, renameWithRetrySync } from "../rename.js"

const directory = (root: string): string => join(root, "webview-view-states")
const file = (root: string, key: string): string => join(directory(root), `${createHash("sha256").update(key).digest("hex")}.json`)
const tombstone = (path: string): string => path.replace(/\.json$/, ".forgotten")

function missing(error: unknown): boolean { return (error as NodeJS.ErrnoException).code === "ENOENT" }

function ownedBy(text: string, extensionId: string, provider: string, viewId: string): boolean {
  try {
    const value = JSON.parse(text) as { key?: string } | null
    const owner = typeof value?.key === "string" ? ViewOwnerKey.parse(value.key) : undefined
    return owner?.extensionId === extensionId && owner.providerPath === provider && owner.viewId === viewId
  } catch (error) {
    // A syntactically broken document is unreadable by either build. Leave
    // the original bytes alone for recovery. I/O errors still fail the fence.
    if (!(error instanceof SyntaxError)) throw error
    console.warn("[webview] skipping malformed archived state")
    return false
  }
}

async function clearMarker(path: string): Promise<void> {
  try { await unlink(tombstone(path)) }
  catch (error) { if (!missing(error)) throw error }
}

async function remove(path: string): Promise<void> {
  try { await unlink(path) }
  catch (error) {
    if (!missing(error)) {
      await writeFile(tombstone(path), "", { flush: true })
      console.warn("[webview] cannot remove archived state; tombstoned", error)
      return
    }
  }
  await clearMarker(path)
}

export async function loadViewState(root: string, key: string): Promise<unknown> {
  const path = file(root, key)
  try {
    await readFile(tombstone(path))
    await remove(path)
    return undefined
  } catch (error) { if (!missing(error)) throw error }
  try {
    const value = JSON.parse(await readFile(path, "utf8")) as { key?: string; state?: unknown }
    return value.key === key ? value.state : undefined
  } catch (error) {
    if (!missing(error)) throw error
    return undefined
  }
}

export async function saveViewState(root: string, key: string, state: unknown, publishing?: (temporary: string) => void): Promise<void> {
  await mkdir(directory(root), { recursive: true })
  const target = file(root, key)
  const temporary = `${target}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, JSON.stringify({ key, state }), { flag: "wx", flush: true, mode: 0o600 })
    publishing?.(temporary)
    await renameWithRetry(temporary, target)
    await clearMarker(target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") void unlink(temporary).catch(() => undefined)
    throw error
  }
}

export async function forgetViewStates(root: string, extensionId: string, provider: string, viewId: string): Promise<void> {
  let names: string[]
  try { names = await readdir(directory(root)) }
  catch (error) { if (!missing(error)) throw error; return }
  let failure: unknown
  for (const name of names.filter(name => /^[a-f0-9]{64}\.json$/.test(name))) {
    try {
      const path = join(directory(root), name)
      if (ownedBy(await readFile(path, "utf8"), extensionId, provider, viewId)) await remove(path)
    } catch (error) { if (!missing(error)) failure = error }
  }
  if (failure) throw new Error("Could not forget all archived states", { cause: failure })
}

function unlinkIfPresent(path: string): void {
  try { unlinkSync(path) } catch (error) { if (!missing(error)) throw error }
}

/** Node's exit event cannot start async work. Never called on a live flush,
 * shutdown RPC or supervisor timeout. Retire any older rename source first. */
export function rescueArchive(root: string, publishing: string | undefined, forgotten: Iterable<[string, string, string]>, drafts: ReadonlyMap<string, { state: unknown }>): void {
  if (publishing) unlinkIfPresent(publishing)
  const owners = [...forgotten]
  mkdirSync(directory(root), { recursive: true })
  if (owners.length) {
    for (const name of readdirSync(directory(root))) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue
      const path = join(directory(root), name)
      try {
        const text = readFileSync(path, "utf8")
        if (!owners.some(owner => ownedBy(text, ...owner))) continue
        try { unlinkIfPresent(path) }
        catch { writeFileSync(tombstone(path), "", { flush: true }) }
      } catch (error) { if (!missing(error)) console.warn("[webview] emergency removal failed", error) }
    }
  }
  for (const [key, { state }] of drafts) {
    const target = file(root, key)
    const temporary = `${target}.${randomUUID()}.tmp`
    try {
      writeFileSync(temporary, JSON.stringify({ key, state }), { flag: "wx", flush: true, mode: 0o600 })
      renameWithRetrySync(temporary, target, "exit")
      unlinkIfPresent(tombstone(target))
    } catch (error) { console.warn("[webview] emergency publication failed", error) }
  }
}
