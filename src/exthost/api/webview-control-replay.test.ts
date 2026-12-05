// Accepted controls remain desired state until a shell recipient accepts them.
import { expect, it, vi } from "vitest"
import { Webviews } from "./webview.js"

const turn = () => new Promise<void>(resolve => setImmediate(resolve))

it.each(["false", "throw"])("replays a setter after delayed %s without changing identical HTML", async failure => {
  vi.useFakeTimers()
  let online = true
  const received: string[] = []
  const bc = vi.fn((channel: string, payload: unknown) => {
    if (!online) {
      if (failure === "throw") throw new Error("disconnected")
      return false
    }
    if (channel === "kamin:webview:html") received.push((payload as { html: string }).html)
    return true
  })
  const views = new Webviews(bc)
  try {
  const panel = views.createPanel("form", "form", 1, {})
  const pending = panel.webview.postMessage("before")
  panel.webview.html = "latest"
  await vi.advanceTimersByTimeAsync(1)
  const frame = bc.mock.calls.find(([channel]) => channel === "kamin:webview:post")?.[1] as {
    batch: { targets: Record<string, { owner: string; document: string; sequence: number }> }[]
  }
  const target = frame.batch[0]?.targets["webview-1"]
  if (!target) throw new Error("post target missing")
  online = false
  views.deliverMessage("webview-1", { __kaminAck: true, ...target, accepted: true }, target.owner)
  expect(await pending).toBe(true)
  expect(received).toEqual([])
  online = true
  panel.webview.html = "latest" // API equality must not erase the retained publication.
  await vi.advanceTimersByTimeAsync(250)
  expect(received).toEqual(["latest"])
  } finally { views.dispose(); vi.useRealTimers() }
})

it("does not synchronously drain another owner's full post buffer for a setter", async () => {
  const bc = vi.fn()
  const views = new Webviews(bc)
  const busy = views.createPanel("busy", "busy", 1, {})
  const neighbor = views.createPanel("neighbor", "neighbor", 1, {})
  for (let i = 0; i < 100; i++) void busy.webview.postMessage({ i })
  neighbor.webview.html = "responsive"
  expect(bc.mock.calls.filter(([channel]) => channel === "kamin:webview:post")).toHaveLength(0)
  expect(bc).toHaveBeenLastCalledWith("kamin:webview:html", expect.objectContaining({ html: "responsive" }))
  views.dispose()
  await turn()
})
