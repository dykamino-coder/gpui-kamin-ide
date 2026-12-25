// Small UI settings use the host state API. In native CEF that API is
// document-local; callers must not infer durable app persistence from it.
// Console snapshots have their own bounded cache and never enter state IPC.
import { vscodeApi } from "./webview-api.js"

const STATE_KEY = "ls"

function load(): Record<string, string> {
  const s = vscodeApi.getState()
  const ls = (s as { [STATE_KEY]?: unknown } | null)?.[STATE_KEY]
  return ls && typeof ls === "object"
    ? Object.fromEntries(Object.entries(ls as Record<string, string>).filter(([key]) => !key.startsWith("xterm-snapshot:")))
    : {}
}

let mem = load()

// A host may retain the object passed to setState. Never mutate an accepted
// snapshot, and only advance the local cache after the host accepts the next.
let pending: Record<string, string> | undefined
function commit(next: Record<string, string>): void {
  if (pending) { pending = next; return }
  const state = (vscodeApi.getState() as Record<string, unknown> | null) ?? {}
  vscodeApi.setState({ ...state, [STATE_KEY]: next })
  mem = next
}

// Copy once per batch, regardless of how many keys are being updated.
function editable(): Record<string, string> {
  return pending && pending !== mem ? pending : { ...mem }
}

export const storage = {
  /** Group synchronous changes into one host write, including removals. */
  batch(change: () => void): void {
    if (pending) { change(); return }
    pending = mem
    let next: Record<string, string>
    try { change(); next = pending } finally { pending = undefined }
    if (next !== mem) commit(next)
  },
  getItem(key: string): string | null {
    const values = pending ?? mem
    return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : null
  },
  setItem(key: string, value: string): void {
    const text = String(value)
    if (storage.getItem(key) === text) return
    const next = editable()
    Object.defineProperty(next, key, { value: text, enumerable: true, configurable: true, writable: true })
    commit(next)
  },
  removeItem(key: string): void {
    if (storage.getItem(key) === null) return
    const next = editable()
    delete next[key]
    commit(next)
  },
  clear(): void {
    commit({})
  },
}
