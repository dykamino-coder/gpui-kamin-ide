// INC-2026-0055: one refused write to the parent held every later update of the
// page it belonged to, because the call that sent it never got an outcome.
import { expect, it } from "vitest"
import { WebviewPostQueue } from "../exthost/api/webview-post-queue.js"
import { childBroadcast, serveBroadcast } from "./exthost-bridge/broadcast.js"
import type { MessagePortLike } from "./port.js"
import type { RpcFrame } from "./protocol.js"
import { RpcEndpoint } from "./rpc.js"

const CONTROL = "kamin:webview:update"

/** Two ends of a channel; `refuse` picks the frames the transport cannot write. */
function channel(refuse: (frame: RpcFrame) => boolean): [RpcEndpoint, RpcEndpoint] {
  const listeners: ((frame: RpcFrame) => void)[][] = [[], []]
  const end = (own: number): MessagePortLike => ({
    post: (frame, refused) => {
      queueMicrotask(() => {
        if (refuse(frame)) refused?.(new Error("write UNKNOWN"))
        else for (const fn of listeners[1 - own] ?? []) fn(frame)
      })
    },
    onFrame: (fn) => { listeners[own]?.push(fn) },
  })
  return [new RpcEndpoint(end(0)), new RpcEndpoint(end(1))]
}

const once = (matches: (frame: RpcFrame) => boolean): ((frame: RpcFrame) => boolean) => {
  let left = 1
  return (frame) => matches(frame) && left-- > 0
}

it("a refused page update is sent again and the later ones follow it", async () => {
  const [child, parent] = channel(once((frame) => frame.kind === "req"))
  const seen: unknown[] = []
  serveBroadcast(parent, (name, payload) => { seen.push([name, payload]); return true })
  const queue = new WebviewPostQueue(childBroadcast(child))
  queue.broadcastAfterPosts(CONTROL, { id: "chat", n: 1 })
  queue.broadcastAfterPosts(CONTROL, { id: "chat", n: 2 })
  await expect.poll(() => seen, { timeout: 2000 }).toEqual([
    [CONTROL, { id: "chat", n: 1 }],
    [CONTROL, { id: "chat", n: 2 }],
  ])
  expect(child.pendingCount).toBe(0)
})

it("a refused call is rejected with the reason of the transport", async () => {
  const [child] = channel(() => true)
  await expect(child.call("host:any")).rejects.toThrow("write UNKNOWN")
  expect(child.pendingCount).toBe(0)
})

it("a caller whose answer was refused learns that instead of waiting", async () => {
  const [child, parent] = channel(once((frame) => frame.kind === "res"))
  parent.handle("host:read", () => "a large answer")
  await expect(child.call("host:read")).rejects.toThrow("write UNKNOWN")
})
