// Real loopback WebSocket server and client; synthetic method table.
import { afterEach, expect, it } from "vitest"
import { WebSocket } from "ws"
import { startWsRpcServer, type WsRpcServer } from "./ws-server.js"

let server: WsRpcServer | undefined
const sockets: WebSocket[] = []
afterEach(() => {
  for (const socket of sockets.splice(0)) socket.terminate()
  server?.close()
  server = undefined
})

async function connect(target: WsRpcServer): Promise<WebSocket> {
  const socket = new WebSocket(`ws://127.0.0.1:${target.port}/rpc?token=${target.token}`)
  sockets.push(socket)
  await new Promise((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject) })
  return socket
}

it("closes a client that sends a frame that is not RPC, and tells pending calls why", async () => {
  server = await startWsRpcServer(new Map())
  const socket = await connect(server)
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    socket.once("close", (code, reason) => { resolve({ code, reason: reason.toString() }) })
  })
  const pending = server.request("showQuickPick")
  void pending.catch(() => undefined)
  socket.send("{not json")
  expect(await closed).toMatchObject({ code: 1007 })
  await expect(pending).rejects.toThrow(/invalid RPC frame/)
})

it("drops a client that stops reading once its unsent output exceeds the limit", async () => {
  server = await startWsRpcServer(new Map(), { maxBufferedBytes: 4 * 1024 * 1024 })
  const socket = await connect(server)
  // A client that never reads: the kernel buffers fill and Node holds the rest.
  ;(socket as unknown as { _socket: { pause(): void } })._socket.pause()
  const chunk = "x".repeat(1024 * 1024)
  let attached = true
  for (let i = 0; i < 64 && attached; i++) {
    attached = server.broadcast("output", chunk)
    await new Promise((resolve) => { setTimeout(resolve, 5) })
  }
  expect(attached).toBe(false)
})
