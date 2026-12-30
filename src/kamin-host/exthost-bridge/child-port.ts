//! Fork transport and parent services shared by the boot seed and mirror updates.
import type { ChildProcess } from "node:child_process"
import { endProcessTree } from "../../../extensions/claude-bridge/packages/host/process-tree.js"
import type { KaminSession, SessionsSnapshot } from "../../api/types.js"
import type { HostFs, WatchEvent } from "../../exthost/host-services.js"
import type { MessagePortLike } from "../port.js"
import { SLOW_FRAME_MS, isRpcFrame } from "../protocol.js"
import { RpcPeerDisconnectedError } from "../rpc.js"
import type { Selection } from "../services/sessions.js"

/** Kill an exthost child AND its descendants (the language servers extensions
 *  fork — gopls, rust-analyzer, volar…). Without this, a crash-respawn stacks a
 *  fresh generation of LS processes on top of the orphaned old ones (up to
 *  RESPAWN_GIVE_UP generations, each hundreds of MB); the app-level Job Object
 *  only reaps them on full exit. Fire-and-forget through the shared tree end.
 *  It takes the child, not its pid: the pid of an exited child may already
 *  belong to another program, and only the child tells that it has exited. */
export function killProcessTree(root: ChildProcess | null): void {
  if (root) void endProcessTree(root)
}

export interface ParentDeps {
  dataDir: string
  builtinDir: string
  userExtDir: string
  /** ws.broadcast — host→renderer fire-and-forget. */
  broadcast: (channel: string, payload: unknown) => unknown
  /** ws.request — host→renderer request/response. */
  request: <T>(method: string, ...params: unknown[]) => Promise<T>
  fs: HostFs
  workspace: { getFolderPath: () => string | null; onChange: (fn: (p: string | null) => void) => void }
  sessions: {
    list: () => SessionsSnapshot | null
    getActive: () => KaminSession | null
    onChange: (fn: (s: SessionsSnapshot, selection?: Selection) => void) => void
    onActiveChange: (fn: (s: KaminSession | null) => void) => void
    create: (projectId?: string, name?: string) => KaminSession
    setActive: (id: string) => void
    update: (id: string, patch: { name?: string; pinned?: boolean; metadata?: Record<string, unknown> }) => KaminSession | null
    delete: (id: string) => void
  }
  watch: { subscribe: (fn: (events: readonly WatchEvent[]) => void) => () => void }
}

export interface ExtHostHandle {
  /** Route a renderer-facing call into the child (returns its result). */
  invoke: <T>(method: string, ...params: unknown[]) => Promise<T>
  /** `why`: what the shell said of the end (EVT_LEAVING). */
  dispose: (why?: unknown) => Promise<boolean>
}

export function childPort(child: ChildProcess): MessagePortLike {
  return {
    // A send after the child died (crash → respawn window) must not surface as
    // an unhandled IPC 'error' event, and the call that sent it must not wait.
    post: (frame, refused) => {
      if (!child.connected) { refused?.(new RpcPeerDisconnectedError("extension host is not running")); return }
      child.send(frame, (error) => {
        if (!error) return
        console.error("exthost child: ipc error", error.message)
        refused?.(error)
      })
    },
    onFrame: (fn) => {
      child.on("message", (m: unknown) => {
        if (!isRpcFrame(m)) return
        // Замер обработки кадра от ребёнка: сюда попадает и структурированный
        // клон мегабайтных полезных нагрузок (HTML вью), и вся дальнейшая
        // синхронная работа хендлера.
        const t0 = Date.now()
        fn(m)
        const dt = Date.now() - t0
        if (dt >= SLOW_FRAME_MS) {
          const kind = (m as { method?: string }).method ?? "res"
          console.error(`[child frame] ${kind} ${dt}ms`)
        }
      })
    },
  }
}
