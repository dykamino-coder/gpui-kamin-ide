// PARENT boot — the kamin-host process that owns the user-facing services (file
// index, watcher, workspace, sessions) and the renderer WS link, and
// forks the ext-host CHILD for native-crash isolation. Split from kamin-host.ts
// (now a thin role dispatcher) so the child path never statically pulls this.
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import type { HostFs } from "../exthost/host-services.js"
import { exthostMethods } from "./exthost-bridge/parent-methods.js"
import { forkExtHost } from "./exthost-bridge/parent.js"
import { HOST_STOP_MS } from "./exthost-bridge/protocol.js"
import { JsonStore } from "./json-store.js"
import { EVT_FATAL, EVT_LEAVING, EVT_READY } from "./protocol.js"
import type { RpcEndpoint } from "./rpc.js"
import * as fsIo from "./services/file-io.js"
import { buildServiceMethods, disposeServices } from "./services/index.js"
import * as sessions from "./services/sessions.js"
import * as watcher from "./services/watcher.js"
import * as workspace from "./services/workspace.js"
import { startWsRpcServer, type WsRpcServer } from "./ws-server.js"

function argValue(name: string): string | null {
  const prefix = `--${name}=`
  const hit = process.argv.find((a) => a.startsWith(prefix))
  return hit ? hit.slice(prefix.length) : null
}

/** Raw filesystem surface the child reaches over RPC — mirrors the in-process
 *  `workspace.fs` wiring. `delete` honors the recursive flag (vscode default
 *  false → non-empty dir throws). */
export function buildHostFs(
  emit: (channel: string, payload: unknown) => void,
  project: () => string | undefined,
): HostFs {
  return {
    stat: (p) => fsIo.statPath(p),
    readFile: (p) => fsIo.readBytes(p),
    writeFile: (p, data) => fsIo.writeBytes(p, data),
    readDirectory: async (p) => (await fsIo.listDir(p)).map((e) => [e.name, e.type] as [string, typeof e.type]),
    createDirectory: (p) => fsIo.makeDir(p),
    // useTrash — семантика vscode workspace.fs.delete: корзина вместо
    // перманентного удаления (опция раньше терялась мостом — ревью).
    delete: (p, recursive, useTrash) => (useTrash ? fsIo.trashPath(p, recursive) : fsIo.deletePath(p, recursive)),
    rename: (src, dst, overwrite) => {
      const owner = project()
      return fsIo.movePath(src, dst, overwrite, move => { emit("kamin:fs:moved", { ...move, project: owner }) })
    },
    copy: (src, dst, overwrite) => fsIo.copyPath(src, dst, overwrite),
  }
}

export async function runHost(endpoint: RpcEndpoint): Promise<void> {
  // The parent runs only services now — an uncaught throw here is a genuine host
  // bug (extensions are isolated in the child). Escalate so the shell restarts us.
  const onFatal = (err: unknown, kind: string): void => {
    console.error(`kamin-host: ${kind}`, err)
    endpoint.emit(EVT_FATAL, { message: err instanceof Error ? err.message : String(err) })
    process.exit(1)
  }
  process.on("uncaughtException", (err) => { onFatal(err, "uncaughtException") })
  process.on("unhandledRejection", (reason) => { onFatal(reason, "unhandledRejection") })

  let leaving: unknown
  endpoint.onEvent((channel, payload) => { if (channel === EVT_LEAVING) leaving = payload })

  const builtinDir = argValue("builtin-dir")
  if (!builtinDir) throw new Error("kamin-host: missing --builtin-dir argument")
  const dataDir = argValue("data-dir")
  if (!dataDir) throw new Error("kamin-host: missing --data-dir argument")
  // Caches (compiled code, transcripts) live in LOCAL app data — they are rebuildable and big,
  // so they must not ride the roaming profile. Older shells don't pass it.
  const cacheDir = argValue("cache-dir") ?? dataDir
  // Extensions run inside THIS process, so the env is how they learn where the
  // local (non-roaming) cache lives. The Bridge extension mirrors transcripts
  // there — tens of MB per session, which must not ride the roaming profile,
  // and its own globalStorage is roaming.
  process.env.KAMIN_CACHE_DIR = cacheDir
  const userExtDir = join(dataDir, "extensions")
  mkdirSync(userExtDir, { recursive: true })

  let ws: WsRpcServer | null = null
  const notices: [string, unknown][] = []
  const broadcast = (channel: string, payload: unknown): boolean => {
    if (ws?.broadcast(channel, payload)) return true
    const storage = channel === "kamin:notification:show" && String((payload as { id?: string }).id).startsWith("storage:")
    if (storage || channel === "kamin:fs:moved") notices.push([channel, payload])
    return false
  }
  const request = <T,>(method: string, ...params: unknown[]): Promise<T> =>
    ws ? ws.request<T>(method, ...params) : Promise.reject(new Error("kamin-host: renderer not ready"))

  const methods = buildServiceMethods({
    dataDir,
    cacheDir,
    flushChild: () => exthost.flushStorage(),
    legacyWorkspacePath: argValue("legacy-workspace"),
    openFolderPath: argValue("open-folder"),
    broadcast,
  })

  const exthost = forkExtHost({
    dataDir, builtinDir, userExtDir, broadcast, request,
    fs: buildHostFs(broadcast, () => sessions.sessionsAvailable() ? sessions.getActiveSession()?.projectId : undefined),
    workspace: {
      getFolderPath: () => workspace.getWorkspaceFolder().path,
      onChange: (fn) => workspace.onWorkspaceChange(fn),
    },
    sessions: {
      list: () => sessions.sessionsAvailable() ? sessions.listSessions() : null,
      getActive: () => sessions.sessionsAvailable() ? sessions.getActiveSession() : null,
      onChange: (fn) => { sessions.onSessionsChange(fn) },
      onActiveChange: (fn) => { sessions.onActiveSessionChange(fn) },
      create: (projectId, name) => sessions.newSession(projectId, name),
      setActive: (id) => { sessions.setActiveSession(id) },
      update: (id, patch) => sessions.updateSession(id, patch),
      delete: (id) => { sessions.deleteSession(id) },
    },
    watch: { subscribe: watcher.addEventSink },
  })

  for (const [m, fn] of exthostMethods(exthost, userExtDir)) methods.set(m, fn)

  // Диагностика памяти (#74 RAM-диета): срез usage и heap-снапшоты ОБОИХ
  // node-процессов по запросу. Внешний инспектор (`process._debugProcess`)
  // блокируется защитным ПО (OpenProcess errno 87) — единственный
  // надёжный путь к ретейнерам прогретого процесса — изнутри.
  methods.set("kamin:diag:memory", async () => ({
    host: { pid: process.pid, ...process.memoryUsage() },
    exthost: await exthost.invoke("diag:memory").catch(() => null),
  }))
  methods.set("kamin:diag:heapSnapshot", async () => {
    const dir = join(cacheDir, "heap")
    mkdirSync(dir, { recursive: true })
    const v8 = await import("node:v8")
    return {
      host: v8.writeHeapSnapshot(join(dir, `host-${process.pid}.heapsnapshot`)),
      exthost: await exthost.invoke("diag:heapSnapshot", dir).catch(() => null),
    }
  })

  ws = await startWsRpcServer(methods, {
    disconnected: () => {
      void exthost.invoke("disconnectModals").catch((error: unknown) => { console.warn("[webview] disconnect", error) })
    },
    connected: client => {
      for (const [channel, payload] of notices.splice(0)) client.emit(channel, payload)
    },
  })

  let stopping = false
  const stop = (): void => {
    if (stopping) return
    stopping = true
    // One deadline, including extension cleanup. Begin saving parent edits
    // now and collect any final changes from deactivation before exiting.
    const child = exthost.dispose(leaving)
    const deadline = setTimeout(() => { JsonStore.exitAfterDrain(false) }, HOST_STOP_MS)
    JsonStore.startClosing(HOST_STOP_MS)
    void child.then(async childSaved => {
      const saved = await disposeServices(true)
      clearTimeout(deadline)
      ws.close()
      JsonStore.exitAfterDrain(saved && childSaved)
    }).catch(() => { JsonStore.exitAfterDrain(false) })
  }
  // The shell closes this process's stdin when its window is gone, and the
  // system closes it if the shell died.
  if (process.env.KAMIN_HOST_TRANSPORT === "stdio") {
    if (process.stdin.readableEnded) stop()
    else process.stdin.once("end", stop)
  }

  // Emit READY the instant the WS server is up — do NOT wait for the child to
  // finish activating extensions. The renderer connects and hydrates the
  // PARENT-owned UI state immediately (sessions, open folder),
  // instead of staring at an empty window for seconds while heavy extensions
  // (GitLens et al.) activate in the child. Extensions then stream into the UI
  // via registry/status-bar broadcasts as the child activates in parallel; the
  // ext count starts at 0 and the footer fills in live.
  endpoint.emit(EVT_READY, { extensions: 0, wsPort: ws.port, wsToken: ws.token })
}
