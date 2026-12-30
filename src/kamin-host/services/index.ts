// Service registration for kamin-host — fills the method table of the shell's
// WebSocket link and orchestrates the workspace lifecycle (the watch
// follows the open folder). Split from `kamin-host.ts` so the entry
// stays a thin boot file.
import { existsSync, rm } from "node:fs"
import { readFile, stat } from "node:fs/promises"
import { join } from "node:path"
import { disposeWarmSearch } from "../../../extensions/claude-bridge/packages/host/main/mcp/tools/warm-search"
import { drainWrites } from "../confirm-writes.js"
import { JsonStore } from "../json-store.js"
import { HOST_WORKSPACE_SET } from "../protocol.js"
import { setStoreReporter } from "../store-recovery.js"
import { initAppPrefs, getAppPrefs, setAppPrefs } from "./app-prefs.js"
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
async function readBridgeServerUrl(dataDir: string): Promise<string | null> {
  try {
    const file = join(dataDir, "globalStorage", BRIDGE_EXT_ID, "open-claude-bridge-config.json")
    // The extension's ConfigStore persists `{ config: { serverUrl, token }, … }` —
    // the URL is NESTED under `config`, not top-level. Reading it flat always
    // yielded undefined → null → the renderer silently fell back to
    // http://localhost:3456, so a REMOTE server never got its update check (the
    // bug hid locally, where the fallback happens to be the real server).
    // The flat read stays as a fallback for any legacy/flat file.
    const raw = JSON.parse(await readFile(file, "utf8")) as {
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
  /** LOCAL app data — rebuildable caches live here, never in the
   *  roaming profile. Falls back to dataDir on an older shell. */
  cacheDir?: string
  flushChild?: () => Promise<boolean>
  legacyWorkspacePath: string | null
  /** Folder passed by Explorer "Open with KaminIDE" (`--open-folder`). When
   *  set + existing, it overrides the persisted workspace for this launch. */
  openFolderPath?: string | null
  /** Fire-and-forget event toward the renderer (WS broadcast). */
  broadcast: (channel: string, payload: unknown, selection?: sessions.Selection) => void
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
  // Up to 1.1.9 a list of every file was kept here, tens of megabytes of it.
  rm(join(opts.cacheDir ?? opts.dataDir, ".kaminide-index"), { recursive: true, force: true }, () => undefined)
  setStoreReporter(broadcast)
  initAppPrefs(opts.dataDir, broadcast)
  const initial = workspace.initWorkspace(opts.dataDir, opts.legacyWorkspacePath, opts.openFolderPath)
  watcher.watchWorkspace(initial.path)

  // Single chokepoint for changing the open folder: persist + broadcast +
  // watch, no matter who triggered it (user picker, folder close, OR a
  // session switch below). The broadcast goes FIRST so the renderer's tree
  // re-roots instantly — the shell lists each folder itself.
  let selection = 0
  const applyWorkspaceFolder = (path: string | null): void => {
    const ticket = ++selection
    const previous = workspace.getWorkspaceFolder().path
    const target = workspace.setWorkspaceFolder(path).path
    broadcast("kamin:workspace:changed", target)
    if (!target) { watcher.watchWorkspace(null); return }
    if (target !== previous) watcher.suspendWorkspace()
    // Never leave the previous project's tree or storage active while a slow
    // volume wakes. A late result may only affect its own selection (A-B-A).
    const checked = (valid: boolean): void => {
      if (ticket !== selection) return
      if (valid) watcher.watchWorkspace(target)
      else applyWorkspaceFolder(null)
    }
    void stat(target).then(info => { checked(info.isDirectory()) }, (error: unknown) => {
      const code = (error as NodeJS.ErrnoException).code
      if (code === "ENOENT" || code === "ENOTDIR") checked(false)
      else if (ticket === selection) watcher.watchWorkspace(target)
    })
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
      applyWorkspaceFolder(workspace.persistedFolder(opts.legacyWorkspacePath))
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
  methods.set("kamin:sessions:setActive", (id, reply, again, wire) => sessions.setActiveSession(id as string | null, reply, again, wire))
  methods.set("kamin:sessions:closeUnpinned", sessions.closeUnpinned)
  methods.set("kamin:sessions:deactivate", (id) => sessions.deactivateSession(id as string))
  methods.set("kamin:sessions:reorder", (id, beforeId) => sessions.moveSessionBefore(id as string, beforeId as string | null))
  methods.set("kamin:sessions:setState", (id, st, reply) =>
    sessionWrite(id, reply, () => sessions.setSessionState(id as string, st as Parameters<typeof sessions.setSessionState>[1])))
  // The shell awaits this barrier before the Job Object can kill the host.
  methods.set("kamin:sessions:flush", () =>
    drainWrites(() => [JsonStore.flushAll(), opts.flushChild?.() ?? Promise.resolve(true)]))
  // Legacy Electron Bridge cleanup: re-import saved sessions before the shell
  // deletes the old app's config (guarantees nothing is lost).
  methods.set("kamin:bridge:reimportSessions", () => sessions.reimportBridgeSessions())

  methods.set("kamin:iconTheme:load", (jsonPath) => iconTheme.loadIconThemeDoc(jsonPath as string))

  methods.set("kamin:index:findFile", async (q) => await search.findFile(q as string))
  methods.set("kamin:index:findInFiles", async (q) => await findInFiles(q as string))

  return methods
}

/** App-quit path. */
export async function disposeServices(final = false): Promise<boolean> {
  const saved = await drainWrites(() => [JsonStore.flushAll(true)], true, final)
  watcher.watchWorkspace(null)
  disposeWarmSearch()
  return saved
}
