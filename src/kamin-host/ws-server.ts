// WebSocket RPC server — the native Rust shell's direct runtime line to
// kamin-host. Same JSON frames as the startup/lifecycle stdio RPC link; each
// authenticated shell client gets its own RpcEndpoint and shared method table.
// Loopback only, random port, token in the connect URL — the shell
// receives {port, token} from the sidecar-ready stdio event, so nothing is
// discoverable from outside the machine.
import { randomBytes } from "node:crypto"
import type { Server } from "node:http"
import type { WebSocket } from "ws"
import type { MessagePortLike } from "./port.js"
import { SLOW_FRAME_MS, isRpcFrame } from "./protocol.js"
import { RpcEndpoint } from "./rpc.js"
import type { Selection } from "./services/sessions.js"

// An `import` of this module reads each of its fields, and `http.WebSocket` loads all of undici.
const { createServer } = process.getBuiltinModule("node:http")

export type MethodTable = ReadonlyMap<string, (...params: unknown[]) => unknown>

export interface WsRpcServer {
  port: number
  token: string
  /** Fire-and-forget event to every connected client. */
  broadcast(channel: string, payload: unknown, selection?: Selection): boolean
  /** Request/response toward the native shell. Targets the most-recently
   *  connected client — the single app process in practice. Rejects if the
   *  shell WebSocket is not attached. */
  request<T>(method: string, ...params: unknown[]): Promise<T>
  close(): void
}

const TOKEN_BYTES = 24
/** Unsent output a client may hold before it is dropped: a client that stops
 *  reading would otherwise grow this process's memory without bound. */
const MAX_BUFFERED_BYTES = 0x400_0000 // 64 MiB
/** WebSocket close codes (RFC 6455 §7.4.1). */
const CLOSE_NORMAL = 1000
const CLOSE_GOING_AWAY = 1001
const CLOSE_NO_STATUS = 1005
const CLOSE_INVALID_DATA = 1007
/** A close reason must fit the 123-byte close frame payload. */
const CLOSE_REASON_CHARS = 120
const ORDERLY_CLOSE = new Set([CLOSE_NORMAL, CLOSE_GOING_AWAY, CLOSE_NO_STATUS])

export interface WsRpcServerOptions {
  connected?: (client: RpcEndpoint) => void
  maxBufferedBytes?: number
}

/** Ends the connection; its pending calls are rejected with `reason`. */
type Drop = (reason: string, code?: number) => void

function portFromSocket(ws: WebSocket, maxBufferedBytes: number, drop: Drop): MessagePortLike {
  return {
    post: (frame) => {
      if (ws.readyState !== ws.OPEN) {
        // A request must fail its caller; an answer or event for a client
        // that has gone has no one left to read it.
        if (frame.kind === "req") throw new Error("shell client disconnected")
        return
      }
      // Замер отправки: сериализация мегабайтных кадров (HTML вью) — главный
      // подозреваемый в полусекундных остановках цикла родителя.
      const t0 = Date.now()
      const text = JSON.stringify(frame)
      const tSer = Date.now()
      ws.send(text)
      const dt = Date.now() - t0
      if (dt >= SLOW_FRAME_MS) {
        const kind = (frame as { method?: string; id?: unknown }).method ?? "res"
        const KB = 1024
        console.error(`[ws send] ${kind} ${(text.length / KB) | 0}KB сериализация ${tSer - t0}ms всего ${dt}ms`)
      }
      if (ws.bufferedAmount > maxBufferedBytes)
        drop(`shell client stopped reading (${ws.bufferedAmount} bytes unsent)`)
    },
    onFrame: (fn) => {
      ws.on("message", (raw: Buffer | string) => {
        let parsed: unknown
        try { parsed = JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8")) } catch { parsed = undefined }
        // A broken frame breaks the protocol: say so instead of letting the
        // shell's calls wait for answers that will never be matched.
        if (!isRpcFrame(parsed)) { drop("invalid RPC frame from the shell client", CLOSE_INVALID_DATA); return }
        fn(parsed)
      })
    },
  }
}

export async function startWsRpcServer(methods: MethodTable, options: WsRpcServerOptions = {}): Promise<WsRpcServer> {
  const { WebSocketServer } = await import("ws")
  const maxBufferedBytes = options.maxBufferedBytes ?? MAX_BUFFERED_BYTES
  const token = randomBytes(TOKEN_BYTES).toString("base64url")
  const httpServer: Server = createServer()
  const wss = new WebSocketServer({ noServer: true })
  // Insertion-ordered: the last entry is the most-recently connected window,
  // which `request()` targets for host→shell calls.
  const clients = new Set<RpcEndpoint>()
  // A new connection has no base. Only a shell that has loaded the list
  // and explicitly selects with the new protocol can consume a delta.
  const selectionClients = new WeakSet<RpcEndpoint>()

  httpServer.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://localhost")
    if (url.pathname !== "/rpc" || url.searchParams.get("token") !== token) {
      socket.destroy()
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      let dropped: string | undefined
      const drop: Drop = (reason, code) => {
        if (dropped) return
        dropped = reason
        console.error(`[ws] ${reason}; closing the connection`)
        clients.delete(endpoint)
        endpoint.failAll(reason)
        // A client that does not read cannot receive a close frame either.
        if (code === undefined) ws.terminate()
        else ws.close(code, reason.slice(0, CLOSE_REASON_CHARS))
      }
      const endpoint = new RpcEndpoint(portFromSocket(ws, maxBufferedBytes, drop))
      // Диагностика зависаний RPC: логируем каждый вызов дольше секунды —
      // без этого «панелей нет минуту» неотличимо от «хост не отвечает».
      const SLOW_MS = 1000
      for (const [method, fn] of methods) {
        endpoint.handle(method, async (...args: unknown[]) => {
          if (method === "kamin:sessions:setActive" && args[3] === "selection-v1") selectionClients.add(endpoint)
          const t0 = Date.now()
          try {
            return await (fn)(...args)
          } finally {
            const dt = Date.now() - t0
            if (dt >= SLOW_MS) console.error(`[rpc slow] ${method} ${dt}ms`)
          }
        })
      }
      clients.add(endpoint)
      options.connected?.(endpoint)
      ws.on("close", (code) => {
        clients.delete(endpoint)
        if (dropped) return
        if (!ORDERLY_CLOSE.has(code)) console.error(`[ws] shell client closed with code ${code}`)
        // Reject this endpoint's in-flight host→shell calls — otherwise a
        // window reload/reconnect (frequent here) leaves every pending
        // showQuickPick / TextEditor.edit / secrets.store awaiting forever,
        // deadlocking the calling extension and leaking the pending entry.
        endpoint.failAll("shell client disconnected")
      })
    })
  })

  return await new Promise<WsRpcServer>((resolve, reject) => {
    httpServer.once("error", reject)
    httpServer.listen(0, "127.0.0.1", () => {
      const addr = httpServer.address()
      if (addr === null || typeof addr === "string") {
        reject(new Error("ws-server: no bound address"))
        return
      }
      resolve({
        port: addr.port,
        token,
        broadcast: (channel, payload, selection) => {
          for (const c of clients) c.emit(channel, selection && selectionClients.has(c) ? selection : payload)
          return clients.size > 0
        },
        request: <T>(method: string, ...params: unknown[]): Promise<T> => {
          const target = [...clients].at(-1)
          if (!target) return Promise.reject(new Error("ws-server: no shell client attached"))
          return target.call<T>(method, ...params)
        },
        close: () => { wss.close(); httpServer.close() },
      })
    })
  })
}
