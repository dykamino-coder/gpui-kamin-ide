// Per-owner form archive: reading one project never retains every project's
// snapshots in the host's JsonStore. Only successfully written files may evict RAM.
// A snapshot whose owner went away but whose file could not be deleted gets a
// tombstone beside it: it is never read again, and each later read or save of
// that key retries the delete, so a re-enabled owner does not get the old draft.
import { createHash, randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { ViewOwnerKey } from "../../exthost/api/webview-key.js"
import { renameWithRetrySync } from "../rename.js"

const directory = (root: string): string => join(root, "webview-view-states")
const file = (root: string, key: string): string => join(directory(root), `${createHash("sha256").update(key).digest("hex")}.json`)
const tombstone = (path: string): string => path.replace(/\.json$/, ".forgotten")

/** Delete an archived snapshot; a file that stays behind is tombstoned. Returns whether it is gone. */
function remove(path: string): boolean {
  try { unlinkSync(path) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.warn("[webview] cannot remove archived state; tombstoned", error)
      try { writeFileSync(tombstone(path), "") } catch (marker) { console.warn("[webview] cannot tombstone archived state", marker) }
      return false
    }
  }
  try { unlinkSync(tombstone(path)) } catch { /* no tombstone, or retried on the next access */ }
  return true
}

export function loadViewState(root: string, key: string): unknown {
  if (existsSync(tombstone(file(root, key)))) {
    remove(file(root, key))
    return undefined
  }
  try {
    const value = JSON.parse(readFileSync(file(root, key), "utf8")) as { key?: string; state?: unknown }
    return value.key === key ? value.state : undefined
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("[webview] cannot read archived state", error)
    return undefined
  }
}

export function saveViewState(root: string, key: string, state: unknown): void {
  mkdirSync(directory(root), { recursive: true })
  const target = file(root, key)
  const temporary = `${target}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, JSON.stringify({ key, state }), "utf8")
    renameWithRetrySync(temporary, target)
    try { unlinkSync(tombstone(target)) } catch { /* none: the new snapshot is the owner's */ }
  } finally {
    try { unlinkSync(temporary) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("[webview] cannot remove temporary state", error)
    }
  }
}

export function forgetViewStates(root: string, extensionId: string, provider: string, viewId: string): void {
  let names: string[]
  try { names = readdirSync(directory(root)) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("[webview] cannot enumerate archived states", error)
    return
  }
  for (const name of names.filter(name => /^[a-f0-9]{64}\.json$/.test(name))) {
    try {
      const path = join(directory(root), name)
      const value = JSON.parse(readFileSync(path, "utf8")) as { key?: string }
      const owner = value.key ? ViewOwnerKey.parse(value.key) : undefined
      if (owner?.extensionId === extensionId && owner.providerPath === provider && owner.viewId === viewId) remove(path)
    } catch (error) { console.warn("[webview] cannot read archived state", error) }
  }
}
