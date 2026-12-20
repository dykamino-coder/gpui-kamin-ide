import { expect, it, vi } from "vitest"
import { Webviews } from "./webview.js"

it("bounds historical form memory and restores an evicted project's accepted snapshot", () => {
  let root = "project-0"
  let change!: (root: string | null) => void
  const disk = new Map<string, unknown>()
  const store = { load: () => [], save: vi.fn(),
    loadViewState: (key: string) => disk.get(key),
    saveViewState: (key: string, value: unknown) => { disk.set(key, value) },
    forgetViewStates: vi.fn(),
  }
  const host = new Webviews(vi.fn(), {
    getFolderPath: () => root,
    onDidChangeFolder: fn => { change = fn; return () => { /* done */ } },
  }, store)
  const seen: unknown[] = []
  host.registerWebviewViewProvider("form", { resolveWebviewView: (_view, context) => { seen.push(context.state) } }, "/owner", "test.owner")
  for (let i = 0; i < 20; i++) {
    root = `project-${String(i)}`; change(root)
    host.resolveView("form")
    expect(host.persistPanelState("form", { project: i, draft: "x".repeat(100_000) }, "/owner")).toBe(true)
  }
  expect((host as unknown as { viewStates: Map<string, unknown> }).viewStates.size).toBeLessThanOrEqual(8)
  root = "project-0"; change(root); host.resolveView("form")
  expect(seen.at(-1)).toEqual({ project: 0, draft: "x".repeat(100_000) })
  host.disposeForExtension("test.owner", "/owner", ["form"])
  expect(store.forgetViewStates).toHaveBeenCalledWith("test.owner", "/owner", "form")
  host.dispose()
})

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
  expect(f.broadcast).toHaveBeenCalledWith("kamin:webviewView:forget", { id: "unregistered", provider: "/owner", extensionId: "test.owner" })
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
  const entry = { extensionId: "", viewType: "form", title: "Form", state: { draft: 42 } }
  const host = new Webviews(vi.fn(), undefined, { load: () => [entry], save: vi.fn() })
  const deserialize = vi.fn().mockRejectedValueOnce(new Error("transient")).mockResolvedValue(undefined)
  try {
    host.registerSerializer("form", { deserializeWebviewPanel: deserialize })
    host.restore()
    await vi.advanceTimersByTimeAsync(1500)
    expect(deserialize).toHaveBeenCalledTimes(2)
  } finally { host.dispose(); vi.useRealTimers() }
})

it("bounds permanent serializer failures and cancels the old project's retries", async () => {
  vi.useFakeTimers()
  const warning = vi.spyOn(console, "warn").mockImplementation(() => { /* expected failures */ })
  const deserialize = vi.fn().mockRejectedValue(new Error("permanent"))
  const entry = { extensionId: "", viewType: "form", title: "Form", state: "only A" }
  let root = "A"
  let change!: (root: string | null) => void
  const host = new Webviews(vi.fn(), {
    getFolderPath: () => root,
    onDidChangeFolder: fn => { change = fn; return () => { /* disposed */ } },
  }, { load: () => root === "A" ? [entry] : [], save: vi.fn() })
  try {
    host.registerSerializer("form", { deserializeWebviewPanel: deserialize })
    host.restore()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(deserialize).toHaveBeenCalledTimes(4)
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("exhausted"), "form")
    root = "B"; change(root)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(deserialize).toHaveBeenCalledTimes(4)
  } finally { host.dispose(); warning.mockRestore(); vi.useRealTimers() }
})

it("restores handlers and provider snapshots on A to B to A in one child", () => {
  const f = fixture()
  const resolved = vi.fn()
  const received = vi.fn()
  f.host.registerWebviewViewProvider("form", { resolveWebviewView: (view, context) => {
    resolved(context.state)
    ;(view as { webview: { onDidReceiveMessage: (fn: (msg: unknown) => void) => void } }).webview.onDidReceiveMessage(received)
  } }, "/owner", "ext.owner")
  const key = (project: string): string => JSON.stringify(["ext.owner", "/owner", "form", project])
  for (const project of ["A", "B", "A"]) {
    if (project !== "A" || resolved.mock.calls.length > 0) f.switch(project)
    f.host.resolveView("form")
    f.host.deliverMessage("form", project, key(project))
    expect(f.host.persistPanelState("form", project, "/owner", true, project, key(project))).toBe(true)
  }
  expect(resolved.mock.calls).toEqual([[undefined], [undefined], ["A"]])
  expect(received.mock.calls).toEqual([["A"], ["B"], ["A"]])
  f.host.dispose()
})

interface View { webview: { html: string; onDidReceiveMessage: (fn: (msg: unknown) => void) => void }; onDidDispose: (fn: () => void) => void }

it("keeps a window view's page, messages and snapshot across a folder switch, and gives it no folder root", () => {
  const f = fixture()
  const received = vi.fn()
  const chatGone = vi.fn()
  const formGone = vi.fn()
  let chat!: View
  f.host.registerWebviewViewProvider("chat", { resolveWebviewView: (view) => {
    chat = view as View
    chat.webview.onDidReceiveMessage(received)
    chat.onDidDispose(chatGone)
  } }, "/owner", "ext.owner", "window")
  f.host.registerWebviewViewProvider("form", { resolveWebviewView: (view) => { (view as View).onDidDispose(formGone) } }, "/owner", "ext.owner")
  f.host.resolveView("chat")
  f.host.resolveView("form")
  const key = JSON.stringify(["ext.owner", "/owner", "chat", null])
  const identity = f.broadcast.mock.calls.find(([channel, data]) => channel === "kamin:webviewView:identity" && (data as { id: string }).id === "chat")?.[1] as unknown
  expect(identity).toMatchObject({ owner: key, project: null, scope: "window" })
  chat.webview.html = "<p>chat</p>"
  const html = f.broadcast.mock.calls.find(([channel]) => channel === "kamin:webviewView:html")?.[1] as { localResourceRoots: string[] } | undefined
  // Only the extension root: the folder is not readable by a page that outlives it.
  expect(html?.localResourceRoots).toHaveLength(1)
  expect(html?.localResourceRoots).not.toContain("A")

  f.switch("B")
  expect(formGone).toHaveBeenCalledOnce()
  expect(chatGone).not.toHaveBeenCalled()
  const before = f.broadcast.mock.calls.length
  chat.webview.html = "<p>chat in B</p>"
  expect(f.broadcast.mock.calls.length).toBeGreaterThan(before)
  expect(f.host.deliverMessage("chat", "after the switch", key)).toBe(true)
  expect(received).toHaveBeenCalledWith("after the switch")
  expect(f.host.persistPanelState("chat", { draft: 1 }, "/owner", true, null, key)).toBe(true)
  expect(f.host.persistPanelState("chat", { draft: 2 }, "/owner", true, "B", key)).toBe(false)
  f.host.dispose()
})