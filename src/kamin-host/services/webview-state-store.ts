// Per-owner form archive: reading one project never retains every project's
// snapshots in the host's JsonStore. Only successfully written files may evict RAM.
// A snapshot whose owner went away but whose file could not be deleted gets a
// tombstone beside it: it is never read again, and each later read or save of
// that key retries the delete, so a re-enabled owner does not get the old draft.
import { createHash, randomUUID } from "node:crypto"
import { mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { ViewOwnerKey } from "../../exthost/api/webview-key.js"
import { renameWithRetry } from "../rename.js"

const directory = (root: string): string => join(root, "webview-view-states")
const file = (root: string, key: string): string => join(directory(root), `${createHash("sha256").update(key).digest("hex")}.json`)
const tombstone = (path: string): string => path.replace(/\.json$/, ".forgotten")

function missing(error: unknown): boolean { return (error as NodeJS.ErrnoException).code === "ENOENT" }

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

export async function saveViewState(root: string, key: string, state: unknown): Promise<void> {
  await mkdir(directory(root), { recursive: true })
  const target = file(root, key)
  const temporary = `${target}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, JSON.stringify({ key, state }), { flag: "wx", flush: true, mode: 0o600 })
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
      const value = JSON.parse(await readFile(path, "utf8")) as { key?: string }
      const owner = value.key ? ViewOwnerKey.parse(value.key) : undefined
      if (owner?.extensionId === extensionId && owner.providerPath === provider && owner.viewId === viewId) await remove(path)
    } catch (error) { if (!missing(error)) failure = error }
  }
  if (failure) throw new Error("Could not forget all archived states", { cause: failure })
}
