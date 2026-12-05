// Exercise the production child/parent receipt, rather than a substituted sender.
import { expect, it, vi } from "vitest"
import { Webviews } from "../../exthost/api/webview.js"
import type { MessagePortLike } from "../port.js"
import type { RpcFrame } from "../protocol.js"
import { RpcEndpoint } from "../rpc.js"
import { childBroadcast, serveBroadcast } from "./broadcast.js"

it("retains an identical HTML publication until the shell accepts the real IPC call", async () => {
  vi.useFakeTimers()
  const listeners: ((frame: RpcFrame) => void)[][] = [[], []]
  const port = (side: number): MessagePortLike => ({
    post: frame => { void Promise.resolve().then(() => { for (const fn of listeners[1 - side] ?? []) fn(frame) }) },
    onFrame: fn => { listeners[side]?.push(fn) },
  })
  const child = new RpcEndpoint(port(0)), parent = new RpcEndpoint(port(1))
  let online = false
  const received: string[] = []
  serveBroadcast(parent, (channel, payload) => {
    if (!online) return false
    if (channel === "kamin:webview:html") received.push((payload as { html: string }).html)
    return true
  })
  const views = new Webviews(childBroadcast(child))
  try {
    const panel = views.createPanel("audit", "audit", 1, {})
    panel.webview.html = "latest"
    await vi.advanceTimersByTimeAsync(1)
    expect(received).toEqual([])
    online = true
    panel.webview.html = "latest"
    await vi.advanceTimersByTimeAsync(750)
    expect(received).toEqual(["latest"])
  } finally { views.dispose(); child.failAll("test complete"); parent.failAll("test complete"); vi.useRealTimers() }
})
