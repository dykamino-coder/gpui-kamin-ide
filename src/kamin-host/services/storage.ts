// Extension persistence (B9) backing ExtensionContext.globalState /
// workspaceState / secrets + the storage/global-storage/log directories.
//
// Layout under <dataDir>:
//   global-state.json     { byExt: { <extId>: { <key>: value } } }     (all windows)
//   workspace-state.json  { byFolder: { <hash>: { <extId>: {…} } } }   (per open folder)
//   secrets.json          { byExt: { <extId>: { <key>: string } } }    (DPAPI-sealed — see note)
//   globalStorage/<extId>/        — context.globalStorageUri (always present)
//   logs/<extId>/                 — context.logUri (always present)
//   workspaceStorage/<hash>/<extId>/ — context.storageUri (only with a folder open)
//
// SECURITY NOTE: VS Code encrypts secrets at rest (platform keychain /
// keytar). This store holds whatever string it is handed; the kamin-host
// adapter seals values via the Rust shell's DPAPI (services/secret-crypto.ts)
// before they reach here, so on Windows the bytes on disk are `dpapi:<hex>`
// ciphertext tied to the current user. Values without that marker are legacy /
// fallback plaintext (sealed before this landed, or DPAPI unavailable).
import { createHash } from "node:crypto"
import { mkdir } from "node:fs/promises"
import { isAbsolute, join, relative, sep } from "node:path"
import { JsonStore } from "../json-store.js"
import { isDefaultDataDir } from "./default-profile.js"
import { repairFolders, repairGlobal, repairPanels, repairSecrets } from "./store-repairs.js"
import { ViewArchive } from "./view-archive.js"
import { getWorkspaceFolder, onWorkspaceSelection } from "./workspace.js"

type Kv = Record<string, unknown>
interface ExtStates { byExt: Record<string, Kv> }
interface WsStates { byFolder: Record<string, Record<string, Kv>> }
interface SecretStates { byExt: Record<string, Record<string, string>> }
/** One open webview panel, persisted for WebviewPanelSerializer cross-restart. */
export interface PersistedWebviewPanel { viewType: string; title: string; state: unknown }
/** Scoped per open folder (a panel from project A must not restore in B). The
 *  "" key holds panels opened with no folder open. */
interface WebviewPanelsState { byFolder: Record<string, PersistedWebviewPanel[]> }

const HASH_LEN = 16

let dataRoot = ""
let archive: ViewArchive | undefined
const activated = new Set<string>()
const preparing = new Map<string, Promise<void>>()
function prepareDirectory(path: string): Promise<void> {
  const current = preparing.get(path)
  if (current) return current
  const work = mkdir(path, { recursive: true }).then(() => undefined).finally(() => { preparing.delete(path) })
  preparing.set(path, work)
  return work
}

let stopPreparing: (() => void) | undefined
export function isDefaultProfile(): boolean { return !!dataRoot && isDefaultDataDir(dataRoot) }
let globalStore: JsonStore<ExtStates> | null = null
let wsStore: JsonStore<WsStates> | null = null
let secretStore: JsonStore<SecretStates> | null = null
let webviewPanelStore: JsonStore<WebviewPanelsState> | null = null
// workspaceState with no folder open → an in-memory, non-persisted scope (an
// "empty workspace" Memento that still works for the session).
const noFolderWs = new Map<string, Kv>()
const secretListeners = new Map<string, Set<(key: string) => void>>()

export function initStorage(dataDir: string): void {
  dataRoot = dataDir
  archive?.end()
  archive = new ViewArchive(dataDir)
  activated.clear()
  stopPreparing?.()
  stopPreparing = onWorkspaceSelection(async () => {
    await Promise.all([...activated].map(prepareWorkspaceStorage))
  })
  globalStore = new JsonStore<ExtStates>(dataDir, "global-state", { byExt: {} }, repairGlobal)
  wsStore = new JsonStore<WsStates>(dataDir, "workspace-state", { byFolder: {} }, repairFolders)
  secretStore = new JsonStore<SecretStates>(dataDir, "secrets", { byExt: {} }, repairSecrets)
  webviewPanelStore = new JsonStore<WebviewPanelsState>(dataDir, "webview-panels", { byFolder: {} }, repairPanels)
}

// ── webview panels (WebviewPanelSerializer cross-restart, per-folder) ────
export function onPanelsRecovered(fn: () => void): () => void {
  return webviewPanelStore?.onRecovery(fn) ?? (() => undefined)
}
export function panelsAvailable(): boolean { return webviewPanelStore?.available ?? true }
export function loadWebviewPanels(root = getWorkspaceFolder().path): PersistedWebviewPanel[] {
  return webviewPanelStore?.get().byFolder[folderKey(root) ?? ""] ?? []
}
export function saveWebviewPanels(panels: PersistedWebviewPanel[], root = getWorkspaceFolder().path): void {
  const all = webviewPanelStore?.get().byFolder ?? {}
  webviewPanelStore?.set({ byFolder: { ...all, [folderKey(root) ?? ""]: panels } })
}

export const loadWebviewState = (key: string): unknown => archive?.load(key)
export const saveWebviewState = (key: string, state: unknown, bytes?: number): void => { archive?.save(key, state, bytes) }
export const forgetWebviewStates = (extensionId: string, provider: string, viewId: string): void => { archive?.forget(extensionId, provider, viewId) }
export const confirmWebviewState = (editor: boolean) => editor ? JsonStore.flushAll() : flushWebviewStates()

/** Extension lifecycle completion includes invalidation of persisted views. */
export async function confirmWebviewChanges(): Promise<void> {
  if (!await flushWebviewStates() || !await JsonStore.flushAll()) throw new Error("Extension changes could not be saved")
}
export const endWebviewStates = () => archive?.end()
export const flushWebviewStates = (closing = false) => archive?.flush(closing) ?? Promise.resolve(true)

/** Stable short hash of the open folder, or null when no folder is open. */
function folderKey(p = getWorkspaceFolder().path): string | null {
  return p ? createHash("sha1").update(p).digest("hex").slice(0, HASH_LEN) : null
}

/** extId is `publisher.name`; keep it filesystem-safe for the dir layout. */
function safeId(extId: string): string {
  return extId.replace(/[^\w.-]/g, "_")
}

/** Apply one Memento write to a copied key-value map (`undefined` removes). */
function writeKv(kv: Kv, key: string, value: unknown): Kv {
  if (value === undefined) {
    const { [key]: _omit, ...rest } = kv
    return rest
  }
  return { ...kv, [key]: value }
}

// ── globalState (all windows) ────────────────────────────────
export function globalGet(extId: string, key: string): unknown {
  return globalStore?.get().byExt[extId]?.[key]
}
export function globalKeys(extId: string): readonly string[] {
  return Object.keys(globalStore?.get().byExt[extId] ?? {})
}
export function globalUpdate(extId: string, key: string, value: unknown): void {
  const all = globalStore?.get().byExt ?? {}
  globalStore?.set({ byExt: { ...all, [extId]: writeKv(all[extId] ?? {}, key, value) } })
}

// ── workspaceState (per open folder; in-memory when none) ─────
export function workspaceGet(extId: string, key: string): unknown {
  const fk = folderKey()
  if (!fk) return noFolderWs.get(extId)?.[key]
  return wsStore?.get().byFolder[fk]?.[extId]?.[key]
}
export function workspaceKeys(extId: string): readonly string[] {
  const fk = folderKey()
  if (!fk) return Object.keys(noFolderWs.get(extId) ?? {})
  return Object.keys(wsStore?.get().byFolder[fk]?.[extId] ?? {})
}
export function workspaceUpdate(extId: string, key: string, value: unknown): void {
  const fk = folderKey()
  if (!fk) {
    noFolderWs.set(extId, writeKv(noFolderWs.get(extId) ?? {}, key, value))
    return
  }
  const all = wsStore?.get().byFolder ?? {}
  const folder = { ...(all[fk] ?? {}) }
  folder[extId] = writeKv(folder[extId] ?? {}, key, value)
  wsStore?.set({ byFolder: { ...all, [fk]: folder } })
}

// ── secrets (PLAINTEXT — see file header) ────────────────────
export function secretGet(extId: string, key: string): string | undefined {
  return secretStore?.get().byExt[extId]?.[key]
}
export function secretKeys(extId: string): readonly string[] {
  return Object.keys(secretStore?.get().byExt[extId] ?? {})
}
export function secretSet(extId: string, key: string, value: string): void {
  const all = secretStore?.get().byExt ?? {}
  secretStore?.set({ byExt: { ...all, [extId]: { ...(all[extId] ?? {}), [key]: value } } })
  fireSecret(extId, key)
}
export function secretDelete(extId: string, key: string): void {
  const all = secretStore?.get().byExt ?? {}
  const { [key]: _omit, ...rest } = all[extId] ?? {}
  secretStore?.set({ byExt: { ...all, [extId]: rest } })
  fireSecret(extId, key)
}
export function onSecretChange(extId: string, listener: (key: string) => void): () => void {
  let set = secretListeners.get(extId)
  if (!set) { set = new Set(); secretListeners.set(extId, set) }
  set.add(listener)
  return () => { set.delete(listener) }
}
function fireSecret(extId: string, key: string): void {
  for (const fn of secretListeners.get(extId) ?? []) fn(key)
}

// ── storage directories ──────────────────────────────────────
/** The context getters are synchronous. Prepare directories before activation,
 * and start preparing the new workspace as soon as its mirror changes. */
export async function prepareStorage(extId: string): Promise<void> {
  activated.add(extId)
  await Promise.all([prepareDirectory(globalStorageDir(extId)), prepareDirectory(logDir(extId)), prepareWorkspaceStorage(extId)])
}

async function prepareWorkspaceStorage(extId: string): Promise<void> {
  const path = storageDir(extId)
  if (!path) return
  // Optional. A locked workspaceStorage must not prevent unrelated activation.
  try { await prepareDirectory(path) }
  catch (error) { console.warn("Cannot prepare extension workspace storage", error) }
}
/** context.globalStorageUri — always available. */
export function globalStorageDir(extId: string): string {
  return join(dataRoot, "globalStorage", safeId(extId))
}
/** context.logUri — always available. */
export function logDir(extId: string): string {
  return join(dataRoot, "logs", safeId(extId))
}
/** context.storageUri — null when no workspace folder is open (VS Code parity). */
export function storageDir(extId: string): string | null {
  const fk = folderKey()
  return fk ? join(dataRoot, "workspaceStorage", fk, safeId(extId)) : null
}

export function pendingStorage() {
  return [globalStore?.whenAvailable(), secretStore?.whenAvailable(), wsStore?.whenAvailable()]
}

/** A workspace.fs operation can arrive immediately after a folder switch.
 * Only the directory containing this file can delay its request. */
export function preparingStorage(path: string): Promise<void> | undefined {
  if (!dataRoot || !preparing.size) return
  const root = join(dataRoot, "workspaceStorage")
  const [folder, extension] = relative(root, path).split(sep)
  if (!folder || !extension || folder !== folderKey()) return
  return preparing.get(join(root, folder, extension))
}

// A retained URI can outlive its workspace. Never mutate another folder's
// workspaceStorage through the extension filesystem bridge.
export function checkStoragePath(path: string): void {
  if (!dataRoot) return
  const rel = relative(join(dataRoot, "workspaceStorage"), path)
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) return
  if (rel.split(sep)[0] !== folderKey()) throw new Error("Workspace changed. Read storageUri again before writing.")
}
