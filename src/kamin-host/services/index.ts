// Service registration for kamin-host — fills the method table of the shell's
// WebSocket link and orchestrates the workspace lifecycle (watch + index
// follow the open folder). Split from `kamin-host.ts` so the entry
// stays a thin boot file.
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { disposeWarmSearch } from "../../../extensions/claude-bridge/packages/host/main/mcp/tools/warm-search"
import { JsonStore } from "../json-store.js"
import { HOST_WORKSPACE_SET } from "../protocol.js"
import { setStoreReporter } from "../store-recovery.js"
import { initAppPrefs, getAppPrefs, setAppPrefs } from "./app-prefs.js"
import * as fileIndex from "./file-index.js"
import * as iconTheme from "./icon-theme.js"
import * as search from "./search.js"
import * as sessions from "./sessions.js"
import { findInFiles } from "./text-search.js"
import * as watcher from "./watcher.js"
import * as workspace from "./workspace.js"

export type Handler = (...params: unknown[]) => unknown

/** The Claude Bridge extension's id — its global storage holds the configured
 *  server URL that KaminIDE's self-updater points at. */
const BRIDGE_EXT_ID = "dykamino-studio.claude-bridge"

/** Read the Claude Bridge extension's configured server URL from its global
 *  storage (written by the extension's ConfigStore). Returns null when the
 *  extension hasn't been configured yet, so the renderer's updater falls back
 *  to the default localhost server. This lives host-side because only the host
 *  knows the data dir; reading the file directly (rather than via the ext-host)
 *  keeps it available even under crash isolation, where the child owns config. */
function readBridgeServerUrl(dataDir: string): string | null {
  try {
    const file = join(dataDir, "globalStorage", BRIDGE_EXT_ID, "open-claude-bridge-config.json")
    // The extension's ConfigStore persists `{ config: { serverUrl, token }, … }` —
    // the URL is NESTED under `config`, not top-level. Reading it flat always
    // yielded undefined → null → the renderer silently fell back to
    // http://localhost:3456, so a REMOTE server never got its update check (the
    // bug hid locally, where the fallback happens to be the real server).
    // The flat read stays as a fallback for any legacy/flat file.
    const raw = JSON.parse(readFileSync(file, "utf8")) as {
      config?: { serverUrl?: unknown }
      serverUrl?: unknown
    }
    const url = raw.config?.serverUrl ?? raw.serverUrl
    return typeof url === "string" && url ? url : null
  } catch {
    return null
  }
}

export interface ServiceBootOptions {
  dataDir: string
  /** LOCAL app data — rebuildable caches (file index) live here, never in
   *  the roaming profile. Falls back to dataDir on an older shell. */
  cacheDir?: string
  legacyWorkspacePath: string | null
  /** Folder passed by Explorer "Open with KaminIDE" (`--open-folder`). When
   *  set + existing, it overrides the persisted workspace for this launch. */
  openFolderPath?: string | null
  /** Fire-and-forget event toward the renderer (WS broadcast). */
  broadcast: (channel: string, payload: unknown) => void
}

// Delay the recursive scan, but stop watching the previous project immediately.
const WATCH_START_DELAY_MS = 4000

async function onWorkspaceChanged(path: string | null): Promise<void> {
  if (path) {
    watcher.watchWorkspace(path, WATCH_START_DELAY_MS)
    await fileIndex.ensureIndex(path)
  } else {
    watcher.stopWorkspaceWatch()
    fileIndex.clearIndex()
  }
}

// The broadcast still carries the snapshot. Only callers that explicitly
// request an acknowledgement can skip the second copy (quit checks the list).
function sessionWrite(id: unknown, reply: unknown, write: () => unknown): unknown {
  try {
    if (reply === "ack" && !sessions.listSessions().sessions.some(s => s.id === id)) {
      throw new Error("Cannot update a missing session")
    }
    const result = write()
    return reply === "ack" ? true : result
  } catch (err) {
    console.error("Session update failed", err)
    throw err
  }
}

export function buildServiceMethods(opts: ServiceBootOptions): Map<string, Handler> {
  const { broadcast } = opts
  fileIndex.initIndexCacheDir(opts.cacheDir ?? opts.dataDir)
  fileIndex.setRecoveryListener((recoveredRoot) => {
    broadcast("kamin:index:status", { indexing: false, recoveredRoot })
  })
  setStoreReporter(broadcast)
  initAppPrefs(opts.dataDir, broadcast)
  const initial = workspace.initWorkspace(opts.dataDir, opts.legacyWorkspacePath, opts.openFolderPath)
  watcher.addEventSink((_events, index) => {
    // One rebuild per batch — a `rm -rf`-sized flood of unlink events used to
    // trigger a full O(n) key rebuild PER event (O(n²)) and freeze the host.
    void fileIndex.applyFsEventBatch(index)
  })
  // Prime watcher+index for a folder restored from disk, before the
  // renderer's first Ctrl+P.
  if (initial.path) void onWorkspaceChanged(initial.path)

  // Single chokepoint for changing the open folder: persist + broadcast +
  // watch/index, no matter who triggered it (user picker, folder close, OR a
  // session switch below). The broadcast goes FIRST so the renderer's tree
  // re-roots instantly — the shell lists each folder itself and
  // never needs the file index. Building the index (which backs only Ctrl+P /
  // search / findFiles) is deferred to the background, so opening a session in
  // a huge folder doesn't freeze the UI behind a full tree walk.
  const applyWorkspaceFolder = (path: string | null): void => {
    // A session can point at a folder that was since deleted/moved. Without this,
    // setWorkspaceFolder's existsSync guard would silently KEEP the previous
    // folder and re-broadcast it — leaving the tree showing the PREVIOUS
    // session's files after switching. Coerce a missing path to null so the tree
    // clears to the empty state instead of lying with stale contents.
    const target = path !== null && !existsSync(path) ? null : path
    const next = workspace.setWorkspaceFolder(target)
    broadcast("kamin:workspace:changed", next.path)
    if (next.path) {
      // Surface the background index build so the user sees Ctrl+P / search is
      // still warming up (the renderer debounces, so a cached folder won't
      // flash the indicator).
      broadcast("kamin:index:status", { indexing: true })
      void onWorkspaceChanged(next.path).finally(() => { broadcast("kamin:index:status", { indexing: false }) })
    } else {
      void onWorkspaceChanged(next.path)
    }
  }

  // Explorer "Open with KaminIDE" while the app was closed: a new session in that
  // folder, exactly as a running app does. The shell passes the folder once.
  let launchFolder = opts.openFolderPath && existsSync(opts.openFolderPath) ? opts.openFolderPath : null
  const openLaunchFolder = (): void => {
    const folder = launchFolder
    launchFolder = null
    if (folder) sessions.newSessionInFolder(folder)
  }

  // Sessions/Projects (Phase 2). Switching the active session re-roots the tree
  // to its project folder via the chokepoint above.
  sessions.initSessions(opts.dataDir, broadcast)
  workspace.onWorkspaceRecovery(() => {
    const active = sessions.sessionsAvailable() ? sessions.getActiveProjectFolder() : null
    const folder = active ?? launchFolder
    if (folder) applyWorkspaceFolder(folder)
    else {
      const { path } = workspace.restoreWorkspace(opts.legacyWorkspacePath)
      broadcast("kamin:workspace:changed", path)
      void onWorkspaceChanged(path)
    }
  })
  let awaitingInitial = !sessions.sessionsAvailable()
  sessions.onActiveSessionChange(() => {
    const folder = sessions.getActiveProjectFolder()
    const restore = !awaitingInitial || (!launchFolder && folder)
    // The stored sessions arrived late: the launch folder still opens over them,
    // after every listener has seen this change.
    if (awaitingInitial && launchFolder) queueMicrotask(openLaunchFolder)
    awaitingInitial = false
    if (restore && workspace.workspaceAvailable()) applyWorkspaceFolder(folder)
  })
  // Boot: the launch folder wins over the session that was active last run.
  if (sessions.sessionsAvailable()) {
    if (launchFolder) openLaunchFolder()
    else {
      const activeFolder = workspace.workspaceAvailable() && sessions.getActiveProjectFolder()
      if (activeFolder) applyWorkspaceFolder(activeFolder)
    }
  }

  const methods = new Map<string, Handler>()

  methods.set("kamin:workspace:get", () => workspace.getWorkspaceFolder())
  // Self-updater: the Rust `updater_check`/`updater_install` commands need the
  // Bridge server URL to build the update endpoint; only the host knows the
  // data dir where the extension stored it.
  methods.set("kamin:bridge:serverUrl", () => readBridgeServerUrl(opts.dataDir))
  // Native app preferences (background toasts, delete confirmation), see app-prefs.ts.
  methods.set("kamin:prefs:get", () => getAppPrefs())
  methods.set("kamin:prefs:set", (patch) => setAppPrefs(patch as Partial<ReturnType<typeof getAppPrefs>>))
  methods.set(HOST_WORKSPACE_SET, (path) => {
    applyWorkspaceFolder(path as string | null)
    return workspace.getWorkspaceFolder()
  })
  // Sessions/Projects RPC.
  methods.set("kamin:sessions:list", () => sessions.listSessions())
  methods.set("kamin:sessions:newSessionInFolder", (folderPath) => sessions.newSessionInFolder(folderPath as string))
  methods.set("kamin:sessions:newSession", (projectId, name) => sessions.newSession(projectId as string | undefined, name as string | undefined))
  methods.set("kamin:sessions:newNoFolderSession", () => sessions.newNoFolderSession())
  methods.set("kamin:sessions:rename", (id, name) => sessions.renameSession(id as string, name as string))
  methods.set("kamin:sessions:setColor", (id, color) => sessions.setSessionColor(id as string, color as string | null))
  methods.set("kamin:sessions:setPinned", (id, pinned, reply) =>
    sessionWrite(id, reply, () => sessions.setSessionPinned(id as string, pinned as boolean)))
  methods.set("kamin:sessions:delete", (id) => sessions.deleteSession(id as string))
  methods.set("kamin:sessions:deleteProject", (projectId) => sessions.deleteProject(projectId as string))
  methods.set("kamin:sessions:setActive", (id, reply, again) => sessions.setActiveSession(id as string | null, reply, again))
  methods.set("kamin:sessions:deactivate", (id) => sessions.deactivateSession(id as string))
  methods.set("kamin:sessions:reorder", (id, beforeId) => sessions.moveSessionBefore(id as string, beforeId as string | null))
  methods.set("kamin:sessions:setState", (id, st, reply) =>
    sessionWrite(id, reply, () => sessions.setSessionState(id as string, st as Parameters<typeof sessions.setSessionState>[1])))
  // Синхронный сброс JsonStore на диск: шелл зовёт на выходе — Job Object
  // убивает node раньше 200мс-дебаунса, и последний лейаут сессии терялся.
  methods.set("kamin:sessions:flush", () => JsonStore.flushAllSync())
  // Legacy Electron Bridge cleanup: re-import saved sessions before the shell
  // deletes the old app's config (guarantees nothing is lost).
  methods.set("kamin:bridge:reimportSessions", () => sessions.reimportBridgeSessions())

  methods.set("kamin:iconTheme:load", (jsonPath) => iconTheme.loadIconThemeDoc(jsonPath as string))

  methods.set("kamin:index:findFile", (q) => search.findFile(q as string))
  methods.set("kamin:index:findInFiles", async (q) => await findInFiles(q as string))

  return methods
}

/** App-quit path. */
export function disposeServices(): void {
  JsonStore.flushAllSync()
  watcher.stopWorkspaceWatch()
  disposeWarmSearch()
}
