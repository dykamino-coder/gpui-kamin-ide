// Per-owner form archive: reading one project never retains every project's
// snapshots in the host's JsonStore. Only successfully written files may evict RAM.
import { createHash, randomUUID } from "node:crypto"
import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { ViewOwnerKey } from "../../exthost/api/webview-key.js"

const directory = (root: string): string => join(root, "webview-view-states")
const file = (root: string, key: string): string => join(directory(root), `${createHash("sha256").update(key).digest("hex")}.json`)

export function loadViewState(root: string, key: string): unknown {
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
    renameSync(temporary, target)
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
      if (owner?.extensionId === extensionId && owner.providerPath === provider && owner.viewId === viewId) unlinkSync(path)
    } catch (error) { console.warn("[webview] cannot remove archived state", error) }
  }
}
