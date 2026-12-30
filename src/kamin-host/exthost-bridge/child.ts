// Ext-host CHILD entry — `node kamin-host.mjs --role=exthost`. Runs ONLY the
// extension host; a native crash here takes down just this process and the
// parent respawns it. Reaches the parent's services (fs, index, sessions,
// renderer link) over the fork-IPC RpcEndpoint; runs config/storage/documents/
// editors in-process (they only back extensions) seeded from the parent.
import type { KaminSession, SessionsSnapshot } from "../../api/types.js"
import { noteExit } from "../../exthost/exit-reason.js"
import type { WatchEvent } from "../../exthost/host-services.js"
import { startExtHost } from "../../exthost/index.js"
import { settleWithin } from "../../exthost/loader-lifetime.js"
import { reviveCommandArg } from "../mcp-uri.js"
import { SHELL_CLOSE_MESSAGES, SHELL_OPEN_EXTERNAL, SHELL_READ_CLIPBOARD, SHELL_READ_CLIPBOARD_FILES, SHELL_REVEAL_PATH, SHELL_SHOW_INPUT_BOX, SHELL_SHOW_MESSAGE, SHELL_SHOW_OPEN_DIALOG, SHELL_SHOW_SAVE_DIALOG, SHELL_SHOW_QUICK_PICK } from "../protocol.js"
import type { RpcEndpoint } from "../rpc.js"
import * as config from "../services/config.js"
import type { Selection } from "../services/sessions.js"
import * as storage from "../services/storage.js"
import { setWorkspaceFolderMirror } from "../services/workspace.js"
import { setStoreReporter } from "../store-recovery.js"
import { childBroadcast } from "./broadcast.js"
import { installChildCrashContainment } from "./child-crash.js"
import { buildInvokeTable } from "./child-invoke.js"
import { buildSessionsHost, buildStorageHost, buildWorkspaceHost, type ChildDeps } from "./child-proxies.js"
import { flushCompiledCode, keepCompiledCode } from "./compiled-code.js"
import { dismissOnPeerDisconnect } from "./dismiss-on-disconnect.js"
import { shareEditorOptions } from "./editor-options.js"
import { flushChildStorage } from "./flush-storage.js"
import {
  CHILD_FLUSH, CHILD_INVOKE, CHILD_READY, CHILD_RESTART, CHILD_STOP, CHILD_STOP_MS, CHILD_WATCHES,
  type ExtHostSeed,
  HOST_WEBVIEW_REJECTED, HOST_REQUEST_RENDERER, HOST_SEED,
  MIRROR_SESSIONS, MIRROR_SESSIONS_ACTIVE, MIRROR_WATCH, MIRROR_WORKSPACE,
} from "./protocol.js"

// The parent sends full snapshots until CHILD_READY. A selection then changes
// one row of the seeded mirror. Retained extension snapshots must stay intact.
export function mirrorSessions(base: SessionsSnapshot | null, next: SessionsSnapshot | Selection): SessionsSnapshot {
  if ("sessions" in next) return next
  if (!base) throw new Error("Selection before extension host seed")
  const sessions = base.sessions.map(row => row.id === next.selected ? { ...row, lastOpened: next.lastOpened, open: true } : row)
  return { ...base, activeSessionId: next.selected, sessions }
}

const MAX_EARLY_REJECTIONS = 512

export async function runExtHostChild(endpoint: RpcEndpoint): Promise<void> {
  const lifetime: { shutdown?: () => Promise<void>; stopping?: boolean } = {}
  endpoint.handle(CHILD_FLUSH, () => flushChildStorage())
  endpoint.handle(CHILD_STOP, async (why) => {
    noteExit(why)
    lifetime.stopping = true
    if (lifetime.shutdown && !await settleWithin(lifetime.shutdown(), CHILD_STOP_MS)) console.warn("Extension shutdown timed out")
    storage.endWebviewStates()
    return await flushChildStorage(true, true)
  })
  keepCompiledCode(process.env.KAMIN_CACHE_DIR)
  const call = <T,>(method: string, ...params: unknown[]): Promise<T> => endpoint.call<T>(method, ...params)
  const requestRenderer = <T,>(method: string, ...params: unknown[]): Promise<T> =>
    call<T>(HOST_REQUEST_RENDERER, method, params)
  // Закрываемый диалог при разрыве соединения исчезает вместе с окном
  // оболочки; правило вынесено отдельным модулем, чтобы проверяться тестом
  // на настоящем транспорте, а не только через живого ребёнка (BR-19).
  const requestDismissible = <T,>(dismissed: T, method: string, ...params: unknown[]): Promise<T> =>
    dismissOnPeerDisconnect(requestRenderer<T>(method, ...params), dismissed)
  const broadcast = childBroadcast(endpoint)

  const markBooted = installChildCrashContainment(broadcast)

  const seed = await call<ExtHostSeed>(HOST_SEED)
  setWorkspaceFolderMirror(seed.workspaceFolder)
  setStoreReporter(broadcast)
  config.initConfig(seed.dataDir)
  storage.initStorage(seed.dataDir)

  // ── Mirror state fed by the parent's MIRROR_* pushes ──
  const rejections: { handle?: (payload: unknown) => void } = {}
  const earlyRejections: unknown[] = []
  const watchSinks = new Set<(events: readonly WatchEvent[]) => void>()
  let sessionsSnap = seed.sessions.snapshot
  let sessionsActive = seed.sessions.active
  const sessionChange = new Set<(s: SessionsSnapshot) => void>()
  const sessionActiveChange = new Set<(s: KaminSession | null) => void>()
  endpoint.onEvent((channel, payload) => {
    if (channel === HOST_WEBVIEW_REJECTED) {
      if (rejections.handle) rejections.handle(payload)
      else if (earlyRejections.length < MAX_EARLY_REJECTIONS) earlyRejections.push(payload)
    } else if (channel === MIRROR_WORKSPACE) setWorkspaceFolderMirror(payload as string | null)
    else if (channel === MIRROR_WATCH) { for (const fn of watchSinks) fn(payload as WatchEvent[]) }
    else if (channel === MIRROR_SESSIONS) {
      sessionsSnap = mirrorSessions(sessionsSnap, payload as SessionsSnapshot | Selection)
      for (const fn of sessionChange) fn(sessionsSnap)
    }
    else if (channel === MIRROR_SESSIONS_ACTIVE) { sessionsActive = payload as KaminSession | null; for (const fn of sessionActiveChange) fn(sessionsActive) }
  })

  const deps: ChildDeps = {
    call,
    requestRenderer,
    watchFiles: (fn) => {
      if (!watchSinks.size) endpoint.emit(CHILD_WATCHES, true)
      watchSinks.add(fn)
      return () => { if (watchSinks.delete(fn) && !watchSinks.size) endpoint.emit(CHILD_WATCHES, false) }
    },
    sessions: {
      snapshot: () => sessionsSnap,
      active: () => sessionsActive,
      onChange: (fn) => { sessionChange.add(fn); return { dispose: () => { sessionChange.delete(fn) } } },
      onActiveChange: (fn) => { sessionActiveChange.add(fn); return { dispose: () => { sessionActiveChange.delete(fn) } } },
    },
  }

  // Install mirror listeners first. The parent keeps serving workspace RPCs
  // while the extension registry waits for authoritative synchronous getters.
  const waiting = [...storage.pendingStorage(), config.pendingConfig()].filter(task => task !== undefined)
  if (!sessionsSnap) {
    waiting.push(new Promise<void>(resolve => {
      const loaded = () => { sessionChange.delete(loaded); resolve() }
      sessionChange.add(loaded)
    }))
  }
  if (waiting.length) {
    const id = "storage:activation"
    broadcast("kamin:notification:show", {
      id, severity: "warning", title: "Waiting for extension data",
      message: "Extensions will start automatically when storage is available. You can browse files now.",
    })
    await Promise.all(waiting)
    broadcast("kamin:notification:show", { id, severity: "info", message: "Storage recovered. Starting extensions." })
  }

  // Диагностика бюджета старта: сколько занимает подъём exthost до момента,
  // когда становится доступна таблица CHILD_INVOKE (до этого ВСЕ RPC ждут).
  await config.initialSettings()
  const tStart = Date.now()
  if (lifetime.stopping) return
  const host = await startExtHost({
    requestRestart: () => { endpoint.emit(CHILD_RESTART, null) },
    onHostReady: markBooted, // contain extension async errors during activation
    onStarted: flushCompiledCode,
    builtinDir: seed.builtinDir,
    userExtDir: seed.userExtDir,
    broadcast,
    // Options travel only when set: an older shell reads params 0..2 and
    // keeps the plain sticky/auto-dismiss rule (BR-23 transient notices).
    showMessage: (severity, message, items, options) => options
      ? requestDismissible(undefined, SHELL_SHOW_MESSAGE, severity, message, items, options)
      : requestDismissible(undefined, SHELL_SHOW_MESSAGE, severity, message, items),
    // An older shell does not know the method; its toasts just keep their old
    // lifetime, so the refusal is not an error for the extension.
    closeMessages: (owner) => { void requestRenderer(SHELL_CLOSE_MESSAGES, owner).catch(() => undefined) },
    showInputBox: (opts) => requestDismissible(undefined, SHELL_SHOW_INPUT_BOX, opts),
    showQuickPick: (items, options) => requestDismissible(null, SHELL_SHOW_QUICK_PICK, items, options),
    showOpenDialog: (options) => requestDismissible(null, SHELL_SHOW_OPEN_DIALOG, options),
    showSaveDialog: (options) => requestDismissible(null, SHELL_SHOW_SAVE_DIALOG, options),
    openExternal: (target) => requestRenderer(SHELL_OPEN_EXTERNAL, target),
    revealPath: async (path) => {
      const refusal = await requestRenderer<string | null>(SHELL_REVEAL_PATH, path)
      if (refusal) throw new Error(refusal)
    },
    readClipboard: () => requestRenderer(SHELL_READ_CLIPBOARD),
    readClipboardFiles: () => requestRenderer(SHELL_READ_CLIPBOARD_FILES),
    emitOutputEvent: (event) => { broadcast("kamin:output:event", event) },
    workspaceHost: buildWorkspaceHost(deps),
    storage: buildStorageHost(requestRenderer),
    webviewStore: {
      available: storage.panelsAvailable,
      onRecovery: storage.onPanelsRecovered,
      load: (root) => storage.loadWebviewPanels(root),
      save: (panels, root) => { storage.saveWebviewPanels(panels, root) },
      loadViewState: storage.loadWebviewState,
      queueViewState: storage.saveWebviewState,
      forgetViewStates: storage.forgetWebviewStates,
      confirmState: storage.confirmWebviewState,
      confirmChanges: storage.confirmWebviewChanges,
    },
    sessionsHost: buildSessionsHost(deps),
  })

  lifetime.shutdown = () => host.shutdown()
  const rejectPosts = (payload: unknown): void => {
    const frame = payload as { batch?: { targets?: Record<string, { owner: string; document: string; sequence: number }> }[] }
    for (const group of frame.batch ?? []) for (const [id, target] of Object.entries(group.targets ?? {})) {
      void host.webviewMessage(id, { __kaminAck: true, ...target, accepted: false }, target.owner)
    }
  }
  rejections.handle = rejectPosts
  for (const payload of earlyRejections.splice(0)) rejectPosts(payload)

  // Renderer-facing calls the parent routes here: ExtHost methods + Monaco
  // doc/editor sync. reviveCommandArg turns marshalled Uris into real ones.
  console.error(`[boot] startExtHost ${Date.now() - tStart}ms`)
  const table = buildInvokeTable(host, reviveCommandArg)
  endpoint.handle(CHILD_INVOKE, (method, ...params) => {
    if (lifetime.stopping) throw new Error("Extension host is stopping")
    const fn = table[method as string]
    if (!fn) throw new Error(`exthost child: unknown invoke "${String(method)}"`)
    return fn(...params)
  })

  console.error(`[boot] invoke-table live at ${Date.now() - tStart}ms`)
  endpoint.emit(CHILD_READY, { extensions: host.listExtensions().length })
  markBooted()

  // The renderer hydrates registry/extensions/diagnostics the instant the WS
  // connects (host READY is immediate), but that races `loadAll` above — the
  // CHILD_INVOKE handler is only registered once we reach here, so those early
  // pulls reject with "unknown invoke" and the extensions list (which, unlike
  // registry/diagnostics, has no per-item broadcast to self-heal) stays empty.
  // Now that the handler is live, tell the renderer to re-pull the list.
  // Шлём СРАЗУ САМ СПИСОК, а не приглашение перезапросить: ответный
  // `extensions:list` шёл 12-13 с (очередь за блокировками родителя), и клиент
  // узнавал об активации через 35 с при том, что она заняла меньше секунды.
  broadcast("kamin:extensions:changed", { initial: true, list: host.listExtensions() })
  shareEditorOptions(broadcast)
}
