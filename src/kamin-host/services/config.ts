// Configuration layers backing `vscode.workspace.getConfiguration` (B2).
// Merge order: contributed default ← global (user) ← workspace. Defaults
// come from extensions' `contributes.configuration`; the global layer
// persists in `config.json`; the workspace layer is the open folder's
// `.vscode/settings.json` (VS Code's own location, so the file round-trips
// with a real editor). Flat dotted keys throughout — the vscode-api layer
// (ns-config.ts) handles section prefixing and sub-tree reconstruction.
import { randomUUID } from "node:crypto"
import { unwatchFile, watchFile } from "node:fs"
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { applyEdits, modify, parse as parseJsonc, type ParseError } from "jsonc-parser"
import { confirmWrites } from "../confirm-writes.js"
import { JsonStore } from "../json-store.js"
import { renameWithRetry } from "../rename.js"
import { repairConfig } from "./store-repairs.js"
import { getWorkspaceFolder, onWorkspaceChange } from "./workspace.js"

interface GlobalConfig { values: Record<string, unknown> }

const defaults = new Map<string, unknown>()
let globalStore: JsonStore<GlobalConfig> | null = null
let wsCache: Record<string, unknown> | null = null
let wsCacheFolder: string | null = null
const changeListeners = new Set<(keys: readonly string[]) => void>()

/** Start watching the seed folder before waiting for the first workspace switch. */
export function initConfig(dataDir: string): void {
  globalStore = new JsonStore<GlobalConfig>(dataDir, "config", { values: {} }, repairConfig)
  globalStore.onRecovery(() => { fire(Object.keys(getAllConfig())) })
  stopFolder?.()
  followFolder(getWorkspaceFolder().path)
  stopFolder = onWorkspaceChange(followFolder)
}

/** Merge contributed defaults (flat dotted key → default value). Last wins,
 *  which matches VS Code's "later contribution overrides" for duplicates. */
export function registerConfigDefaults(values: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(values)) defaults.set(k, v)
}

function settingsPath(folder: string): string {
  return join(folder, ".vscode", "settings.json")
}

// Poll the path, not a file handle. Atomic save, deletion and a missing
// .vscode directory at startup must all leave the subscription intact.
let stopFolder: (() => void) | undefined
let stopWatching: (() => void) | undefined
const SETTINGS_POLL_MS = 350

function replaceLayer(next: Record<string, unknown>): void {
  const prev = wsCache ?? {}
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)])
  wsCache = next
  const changed = [...keys].filter(key => !isDeepStrictEqual(prev[key], next[key]))
  if (changed.length) fire(changed)
}

let refreshCurrent: (() => Promise<void>) | undefined
let initialRead: Promise<void> | undefined

function followFolder(folder: string | null): void {
  stopWatching?.()
  stopWatching = undefined
  refreshCurrent = undefined
  initialRead = undefined
  // Do not expose the previous project's settings or emit an artificial
  // reset between two equivalent layers. Diff once the new values arrive.
  wsCacheFolder = null
  if (!folder) {
    replaceLayer({})
    return
  }
  const path = settingsPath(folder)
  let initial = true
  let warned: string | undefined
  let retry: NodeJS.Timeout | undefined
  let generation = 0
  const reload = (): void => { void refresh() }
  const refresh = async (): Promise<void> => {
    const version = ++generation
    if (refreshCurrent !== refresh || getWorkspaceFolder().path !== folder) return
    clearTimeout(retry)
    let text: string
    try {
      text = await readFile(path, "utf8")
      if (refreshCurrent !== refresh || version !== generation) return
    } catch (error) {
      if (refreshCurrent !== refresh || version !== generation) return
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        // watchFile only reports stat changes. Unlocking a file need not change its stat.
        retry = setTimeout(reload, SETTINGS_POLL_MS).unref()
        // A locked new folder must not inherit the previous folder's overrides.
        if (initial) { wsCacheFolder = folder; replaceLayer({}) }
        return
      }
      text = "{}"
    }
    const first = initial
    initial = false
    const errors: ParseError[] = []
    const value: unknown = parseJsonc(text, errors, { allowTrailingComma: true, allowEmptyContent: true })
    const object = value !== null && typeof value === "object" && !Array.isArray(value)
    if (errors.length || (value !== undefined && !object)) {
      if (warned !== text) {
        warned = text
        const action = first ? "using recoverable settings" : "keeping previous settings"
        console.warn(`config: Invalid .vscode/settings.json, ${action}`)
      }
      if (!first) return
    } else {
      warned = undefined
    }
    wsCacheFolder = folder
    replaceLayer(object ? value as Record<string, unknown> : {})
  }
  refreshCurrent = refresh
  watchFile(path, { persistent: false, interval: SETTINGS_POLL_MS }, reload)
  stopWatching = () => {
    clearTimeout(retry)
    unwatchFile(path, reload)
  }
  initialRead = refresh()
}

function readWorkspace(): Record<string, unknown> {
  return wsCacheFolder === getWorkspaceFolder().path ? wsCache ?? {} : {}
}

function globalValues(): Record<string, unknown> {
  return globalStore?.available ? globalStore.get().values : {}
}

/** Full merged snapshot — flat dotted keys, workspace winning over global
 *  winning over default. */
export function getAllConfig(): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of defaults) out[k] = v
  Object.assign(out, globalValues(), readWorkspace())
  return out
}

export interface ConfigInspect {
  defaultValue?: unknown
  globalValue?: unknown
  workspaceValue?: unknown
}

/** Per-layer values for one dotted key (drives `WorkspaceConfiguration.inspect`). */
export function inspectConfig(key: string): ConfigInspect {
  const g = globalValues()
  const w = readWorkspace()
  return {
    defaultValue: defaults.has(key) ? defaults.get(key) : undefined,
    globalValue: key in g ? g[key] : undefined,
    workspaceValue: key in w ? w[key] : undefined,
  }
}

/** Apply one key write to the in-memory global layer, returning a fresh copy.
 *  An `undefined` value omits the key (VS Code's "reset" semantics) — done by
 *  destructuring rather than `delete` to keep the layer immutable. */
function writeGlobalLayer(layer: Record<string, unknown>, key: string, value: unknown): Record<string, unknown> {
  if (value === undefined) {
    const { [key]: _omit, ...rest } = layer
    return rest
  }
  return { ...layer, [key]: value }
}

// Serialize workspace-setting writes: each is a read-modify-write on the SAME
// `.vscode/settings.json`, so two concurrent config.update() calls (two
// extensions, or an extension racing a UI change) would both read the same
// original and the second rename would silently drop the first's key. Chain
// every write onto the previous so they apply one-at-a-time.
const writes = new Map<string, Promise<void>>()

async function doWriteWorkspaceSetting(folder: string, key: string, value: unknown): Promise<void> {
  const p = settingsPath(folder)
  // Settings use flat dotted keys (`"editor.fontSize"`), not nested objects,
  // so the json-path is a single segment — the literal dotted key.
  const original = await readFile(p, "utf8").catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    return "{}"
  })
  const edits = modify(original, [key], value, { formattingOptions: { insertSpaces: true, tabSize: 2 } })
  const updated = applyEdits(original, edits)
  // Never recreate a project deleted while a selection was being validated.
  await mkdir(dirname(p)).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
  })
  const tmp = `${p}.${randomUUID()}.tmp` // unique — no interleave
  try {
    await writeFile(tmp, updated, { flush: true, flag: "wx" })
    await renameWithRetry(tmp, p)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") await rm(tmp, { force: true }).catch(() => undefined)
    throw error
  }
}

/** Point-write one setting into `.vscode/settings.json` via jsonc-parser's edit
 *  API (PRESERVES comments/formatting). `undefined` removes the key. Serialized
 *  + atomic. The same reader handles external changes and our writes. */
function writeWorkspaceSetting(folder: string, key: string, value: unknown): Promise<void> {
  const previous = writes.get(folder) ?? Promise.resolve()
  const run = previous.catch(() => undefined).then(() => doWriteWorkspaceSetting(folder, key, value))
    .finally(() => { if (writes.get(folder) === run) writes.delete(folder) })
  writes.set(folder, run)
  return run
}

/** Write a value at a layer. target 1 = Global, ≥2 = Workspace. `undefined`
 *  resets (removes) the key from that layer. */
export async function updateConfig(key: string, value: unknown, target: number): Promise<void> {
  const WORKSPACE_TARGET_FLOOR = 2 // ConfigurationTarget.Workspace / WorkspaceFolder
  if (target >= WORKSPACE_TARGET_FLOOR) {
    const folder = getWorkspaceFolder().path
    if (!folder) throw new Error("No workspace open: cannot write workspace configuration")
    await writeWorkspaceSetting(folder, key, value)
    if (folder === getWorkspaceFolder().path) await refreshCurrent?.()
    return
  } else {
    globalStore?.set({ values: writeGlobalLayer(globalValues(), key, value) })
  }
  fire([key])
}

export function onConfigChange(fn: (keys: readonly string[]) => void): () => void {
  changeListeners.add(fn)
  return () => { changeListeners.delete(fn) }
}

function fire(keys: readonly string[]): void {
  for (const fn of changeListeners) fn(keys)
}

export const pendingConfig = () => globalStore?.whenAvailable()
export const initialSettings = () => initialRead
export async function pendingSettingsWrites(closing = false): Promise<boolean> {
  while (writes.size) {
    if (!await confirmWrites([...writes.values()].map(write => write.then(() => true)), closing)) return false
  }
  return true
}
