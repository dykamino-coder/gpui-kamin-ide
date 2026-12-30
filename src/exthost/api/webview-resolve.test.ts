import { describe, expect, it, vi } from "vitest"
import { Webviews } from "./webview.js"

describe("INC-2026-0110 resolve acknowledgement", () => {
  it("rejects before registration, allowing the shell to retry later", () => {
    const views = new Webviews(vi.fn())
    expect(() => { views.resolveView("late") }).toThrow("Webview view provider not registered")
    const resolve = vi.fn()
    views.registerWebviewViewProvider("late", { resolveWebviewView: resolve })
    views.resolveView("late")
    views.resolveView("late")
    expect(resolve).toHaveBeenCalledTimes(1)
  })
})

describe("BR-05 messages before a view is resolved again", () => {
  const subscribe = (seen: unknown[]) => ({
    resolveWebviewView: (view: unknown) => {
      (view as { webview: { onDidReceiveMessage: (f: (m: unknown) => void) => void } }).webview.onDidReceiveMessage((m) => { seen.push(m) })
    },
  })

  it("hands messages that arrived before resolve to the view, in order", () => {
    // An extension-host respawn: the renderer's iframe keeps sending before the
    // new host has resolved the view (or even registered its provider).
    const views = new Webviews(vi.fn())
    views.deliverMessage("chat", { type: "closeTab", id: "a" })
    const seen: unknown[] = []
    views.registerWebviewViewProvider("chat", subscribe(seen))
    views.deliverMessage("chat", { type: "ping" })
    views.resolveView("chat")
    views.deliverMessage("chat", { type: "after" })
    expect(seen).toEqual([{ type: "closeTab", id: "a" }, { type: "ping" }, { type: "after" }])
  })

  it("keeps the backlog bounded and drops it when the renderer closes the view", () => {
    const views = new Webviews(vi.fn())
    views.deliverMessage("gone", "stale")
    views.disposeFromRenderer("gone")
    for (let i = 0; i < 300; i++) expect(views.deliverMessage("chat", i)).toBe(i < 256)
    for (let i = 0; i < 40; i++) views.deliverMessage(`view-${String(i)}`, i)
    views.deliverMessage("webview-7", "dead panel")
    const seen: unknown[] = []
    const gone: unknown[] = []
    const late: unknown[] = []
    views.registerWebviewViewProvider("chat", subscribe(seen))
    views.registerWebviewViewProvider("gone", subscribe(gone))
    views.registerWebviewViewProvider("view-39", subscribe(late))
    views.resolveView("chat")
    views.resolveView("gone")
    views.resolveView("view-39")
    expect(seen).toHaveLength(256)
    expect(seen[0]).toBe(0)
    expect(seen[255]).toBe(255)
    expect(gone).toEqual([])
    expect(late).toEqual([])
  })
})

describe("journal answers during cold restore", () => {
  const owner = JSON.stringify(["audit", "/audit", "chat", null])
  function cold() {
    let change!: (root: string) => void
    let release!: () => void
    const state = new Promise<void>(resolve => { release = resolve })
    const views = new Webviews(vi.fn(), {
      getFolderPath: () => null,
      onDidChangeFolder: fn => { change = fn; return vi.fn() },
    }, { load: () => [], save: vi.fn(), loadViewState: () => state })
    return { change, release, views }
  }

  it("keeps a window owner's pending batch across a folder change and waits for the subscriber", async () => {
    const { views, release, change } = cold()
    const seen: unknown[] = []
    views.registerWebviewViewProvider("chat", { resolveWebviewView: async view => {
      await Promise.resolve()
      const page = view as { webview: { onDidReceiveMessage: (fn: (msg: unknown) => void) => void } }
      page.webview.onDidReceiveMessage(msg => { seen.push(msg) })
    } }, "/audit", "audit", "window")
    views.resolveView("chat")
    const batch = views.deliverMessages("chat", ["first", "second"], owner)
    expect(batch).toBeInstanceOf(Promise)
    change("other")
    expect(seen).toEqual([])
    release()
    expect(await batch).toEqual([true, true])
    expect(seen).toEqual(["first", "second"])
    views.dispose()
  })

  it("delivers the handshake to a provider which waits for it before completing resolve", async () => {
    const { views, release } = cold()
    const seen = vi.fn()
    views.registerWebviewViewProvider("chat", { resolveWebviewView: view => new Promise<void>(resolve => {
      const page = view as { webview: { onDidReceiveMessage: (fn: (msg: unknown) => void) => void } }
      page.webview.onDidReceiveMessage(msg => { seen(msg); resolve() })
    }) }, "/audit", "audit", "window")
    views.resolveView("chat")
    const receipt = views.deliverFromShell("chat", "ready", owner)
    release()
    expect(await receipt).toBe(true)
    expect(seen).toHaveBeenCalledWith("ready")
    views.dispose()
  })

  it.each(["dispose", "throw", "reject"])("leaves unconsumed frames unanswered on %s", async mode => {
    const { views, release } = cold()
    views.registerWebviewViewProvider("chat", { resolveWebviewView: () => {
      if (mode === "throw") throw new Error("failed to open")
      return Promise.reject(new Error("activation failed"))
    } }, "/audit", "audit", "window")
    views.resolveView("chat")
    const batch = views.deliverMessages("chat", ["first", "second"], owner)
    if (mode === "dispose") views.disposeFromRenderer("chat")
    release()
    expect(await batch).toEqual([])
    views.dispose()
  })
})
