import { expect, it, vi } from "vitest"
import { Webviews } from "./webview.js"

function fixture() {
  let root: string | null = "A"
  let change: (root: string | null) => void = () => { /* no listener */ }
  const broadcast = vi.fn()
  const host = new Webviews(broadcast, {
    getFolderPath: () => root,
    onDidChangeFolder: fn => { change = fn; return () => { /* no listener */ } },
  })
  return { host, broadcast, switch: (next: string) => { root = next; change(next) } }
}

it("scopes both view snapshots and live documents to their project", () => {
  const f = fixture()
  const states: unknown[] = []
  let old!: { html: string }
  f.host.registerWebviewViewProvider("form", { resolveWebviewView: (view, context) => {
    old = (view as { webview: { html: string } }).webview
    states.push(context.state)
  } }, "/owner")
  f.host.resolveView("form")
  f.host.persistPanelState("form", { draft: "A" }, "/owner")
  f.switch("B")
  const count = f.broadcast.mock.calls.length
  old.html = "obsolete A"
  expect(f.broadcast).toHaveBeenCalledTimes(count)
  f.host.resolveView("form", { provider: "/owner", state: { draft: "A" }, project: "A" })
  f.host.persistPanelState("form", { draft: "B" }, "/owner")
  f.switch("A")
  f.host.resolveView("form")
  expect(states).toEqual([undefined, undefined, { draft: "A" }])
  f.host.dispose()
})

it("rejects a panel created reentrantly while its project is being closed", () => {
  const f = fixture()
  const panel = f.host.createPanel("A", "A", 1, {})
  const closed = vi.fn(() => { f.host.createPanel("successor-A", "old callback", 1, {}) })
  panel.onDidDispose(closed)
  f.switch("B")
  expect(closed).toHaveBeenCalledOnce()
  expect(f.broadcast.mock.calls.filter(([c]) => c === "kamin:webview:create")).toHaveLength(1)
  f.host.dispose()
})

it("clears contributed pages before their first provider registration", () => {
  const f = fixture()
  f.host.disposeForExtension("test.owner", "/owner", ["unregistered"])
  expect(f.broadcast).toHaveBeenCalledWith("kamin:webviewView:forget", { id: "unregistered", provider: "/owner" })
  f.host.dispose()
})

it("acknowledges only snapshots accepted by a current owner", () => {
  const f = fixture()
  expect(f.host.persistPanelState("form", "lost", "/owner")).toBe(false)
  f.host.registerWebviewViewProvider("form", { resolveWebviewView: vi.fn() }, "/owner")
  expect(f.host.persistPanelState("form", "foreign", "/other")).toBe(false)
  expect(f.host.persistPanelState("form", "accepted", "/owner")).toBe(true)
  f.host.dispose()
})

it("retries a transient serializer failure without another restore RPC", async () => {
  vi.useFakeTimers()
  const entry = { viewType: "form", title: "Form", state: { draft: 42 } }
  const host = new Webviews(vi.fn(), undefined, { load: () => [entry], save: vi.fn() })
  const deserialize = vi.fn().mockRejectedValueOnce(new Error("transient")).mockResolvedValue(undefined)
  try {
    host.registerSerializer("form", { deserializeWebviewPanel: deserialize })
    host.restore()
    await vi.advanceTimersByTimeAsync(1500)
    expect(deserialize).toHaveBeenCalledTimes(2)
  } finally { host.dispose(); vi.useRealTimers() }
})
