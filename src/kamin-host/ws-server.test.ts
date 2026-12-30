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

it("sends a selection only to opted-in connections, leaving old clients and reconnects on snapshots", async () => {
  const change = { selected: "a", lastOpened: 123 }
  const full = { activeSessionId: "a", sessions: [{ id: "a", open: true, lastOpened: 123 }] }
  const broadcast = () => server?.broadcast("kamin:sessions:changed", full, change)
  server = await startWsRpcServer(new Map([["kamin:sessions:setActive", broadcast]]))
  const sender = await connect(server)
  const other = await connect(server)
  const next = (socket: WebSocket) => new Promise<unknown>(resolve => {
    socket.once("message", (raw: Buffer) => { resolve((JSON.parse(raw.toString()) as { payload: unknown }).payload) })
  })
  const both = Promise.all([next(sender), next(other)])
  sender.send(JSON.stringify({ kind: "req", id: 1, method: "kamin:sessions:setActive",
    params: ["a", "active-only", null, "selection-v1"] }))
  expect(await both).toEqual([change, full])
  const fresh = next(await connect(server))
  broadcast()
  expect(await fresh).toEqual(full)
})
