import { describe, expect, it, vi } from "vitest"
import { Webviews, type PersistedPanel } from "./webview.js"

function fixture(saved: PersistedPanel[]) {
  let snapshot = saved
  const broadcast = vi.fn()
  const host = new Webviews(broadcast, undefined, {
    load: () => snapshot,
    save: (entries) => { snapshot = entries },
  })
  return { host, broadcast, saved: () => snapshot }
}

describe("host audit panel state", () => {
  it("reconnects an open view through public provider registration without a renderer resolve", () => {
    const host = new Webviews(vi.fn())
    const received: string[] = []
    const provider = (label: string) => ({ resolveWebviewView: (view: unknown) => {
      const webview = (view as { webview: { html: string; onDidReceiveMessage: (listener: () => void) => unknown } }).webview
      webview.html = label
      webview.onDidReceiveMessage(() => { received.push(label) })
    } })
    const first = host.registerWebviewViewProvider("form", provider("first"), "/owner")
    host.resolveView("form")
    host.deliverMessage("form", "ping")
    first.dispose()
    host.registerWebviewViewProvider("form", provider("replacement"), "/owner")
    host.deliverMessage("form", "ping")
    expect(received).toEqual(["first", "replacement"])
    host.disposeFromRenderer("form")
    host.registerWebviewViewProvider("form", provider("closed"), "/owner")
    host.deliverMessage("form", "ping")
    expect(received).toEqual(["first", "replacement"])
  })

  it("fences HTML by provider document and orders revisions across repeat resolves", () => {
    const broadcast = vi.fn()
    const host = new Webviews(broadcast)
    let old: { html: string } | undefined
    const registration = host.registerWebviewViewProvider("form", { resolveWebviewView: (v) => {
      old = (v as { webview: { html: string } }).webview
      old.html = "first"
      old.html = "latest"
    } }, "/extension/a")
    host.resolveView("form")
    host.resolveView("form")
    const documents = broadcast.mock.calls.filter(([channel]) => channel === "kamin:webviewView:html").map(([, payload]) => payload as { revision: number; generation: string; provider: string })
    expect(documents.map((p) => p.revision)).toEqual([1, 2, 2])
    expect(documents[0]?.generation).toBe(documents[2]?.generation)
    expect(documents[0]?.provider).toBe("/extension/a")
    host.registerWebviewViewProvider("form", { resolveWebviewView: (v) => {
      const webview = (v as { webview: { html: string } }).webview
      webview.html = "replacement"
    } }, "/extension/b")
    registration.dispose()
    host.resolveView("form")
    const count = broadcast.mock.calls.length
    if (old) old.html = "stale callback"
    expect(broadcast).toHaveBeenCalledTimes(count)
    expect(broadcast.mock.calls.at(-1)?.[1]).toMatchObject({ html: "replacement", provider: "/extension/b", revision: 1 })
    expect((broadcast.mock.calls.at(-1)?.[1] as { generation: string }).generation).not.toBe(documents[0]?.generation)
  })

  it("preserves all pending types through ordinary writes and late registration", () => {
    const entries = ["first", "second"].map((viewType) => ({ extensionId: "", viewType, title: viewType, state: { form: viewType } }))
    const f = fixture(entries)
    f.host.createPanel("new", "new", 1, {})
    expect(f.saved()).toEqual(expect.arrayContaining(entries))
    f.host.restore()
    const deserialize = vi.fn()
    f.host.registerSerializer("second", { deserializeWebviewPanel: deserialize })
    f.host.restore()
    expect(deserialize).toHaveBeenCalledExactlyOnceWith(expect.anything(), { form: "second" })
    expect(f.saved().filter((entry) => entry.viewType === "second")).toHaveLength(1)
    expect(f.saved()).toContainEqual(entries[0])
  })

  it.each(["throw", "reject"])("keeps a %s restoration retryable without duplicate in-flight panels", async (failure) => {
    vi.useFakeTimers()
    try {
    const entry = { extensionId: "", viewType: "form", title: "Form", state: { value: 42 } }
    const f = fixture([entry])
    let finish: (() => void) | undefined
    const deserialize = vi.fn()
      .mockImplementationOnce(() => {
        if (failure === "throw") throw new Error("not ready")
        return Promise.reject(new Error("not ready"))
      })
      .mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve }))
    f.host.registerSerializer("form", { deserializeWebviewPanel: deserialize })
    expect(() => { f.host.restore() }).not.toThrow()
    await vi.advanceTimersByTimeAsync(500)
    expect(f.saved()).toEqual([entry])
    f.host.restore()
    f.host.restore()
    expect(deserialize).toHaveBeenCalledTimes(2)
    expect(f.saved()).toEqual([entry])
    finish?.()
    await vi.advanceTimersByTimeAsync(0)
    f.host.restore()
    expect(deserialize).toHaveBeenCalledTimes(2)
    expect(f.saved()).toEqual([entry])
    const creates = f.broadcast.mock.calls.filter(([channel]) => channel === "kamin:webview:create")
    expect(creates).toHaveLength(2)
    f.host.dispose()
    } finally { vi.useRealTimers() }
  })

  it("passes the latest logical view state to each new provider document", () => {
    const host = new Webviews(vi.fn())
    for (const id of ["one", "two"]) {
      const states: unknown[] = []
      host.registerWebviewViewProvider(id, { resolveWebviewView: (_view, context) => { states.push(context.state) } })
      host.resolveView(id)
      host.persistPanelState(id, { field: id })
      host.disposeFromRenderer(id)
      host.resolveView(id)
      expect(states).toEqual([undefined, { field: id }])
    }
  })

  it("retains a same-owner snapshot through unregister and seeds a fresh extension process before resolve", () => {
    const first = new Webviews(vi.fn())
    const states: unknown[] = []
    const provider = { resolveWebviewView: (_view: unknown, context: { state: unknown }) => { states.push(context.state) } }
    const registration = first.registerWebviewViewProvider("form", provider, "/owner/a")
    first.persistPanelState("form", { draft: "A" }, "/owner/a")
    registration.dispose()
    first.registerWebviewViewProvider("form", provider, "/owner/a")
    first.resolveView("form")
    expect(states).toEqual([{ draft: "A" }])
    const fresh = new Webviews(vi.fn())
    fresh.registerWebviewViewProvider("form", provider, "/owner/a")
    fresh.resolveView("form", { provider: "/owner/a", state: { draft: "B" } })
    expect(states.at(-1)).toEqual({ draft: "B" })
    fresh.persistPanelState("form", { draft: "foreign" }, "/owner/b")
    fresh.disposeFromRenderer("form")
    fresh.resolveView("form")
    expect(states.at(-1)).toEqual({ draft: "B" })
    fresh.registerWebviewViewProvider("form", provider, "/owner/b")
    fresh.resolveView("form", { provider: "/owner/a", state: { draft: "A" } })
    expect(states.at(-1)).toBeUndefined()
  })

  it.each(["resolve", "reject", "pending"])("replaces an in-flight serializer even when the old attempt will %s", async (completion) => {
    const entry = { extensionId: "", viewType: "form", title: "Form", state: { draft: "saved" } }
    const f = fixture([entry])
    let resolve!: () => void
    let reject!: (error: Error) => void
    const old = vi.fn(() => new Promise<void>((yes, no) => { resolve = yes; reject = no }))
    const registration = f.host.registerSerializer("form", { deserializeWebviewPanel: old })
    f.host.restore()
    registration.dispose()
    const replacement = vi.fn()
    f.host.registerSerializer("form", { deserializeWebviewPanel: replacement })
    expect(replacement).toHaveBeenCalledExactlyOnceWith(expect.anything(), entry.state)
    if (completion === "resolve") resolve()
    if (completion === "reject") reject(new Error("obsolete"))
    await new Promise((done) => setImmediate(done))
    f.host.restore()
    expect(replacement).toHaveBeenCalledTimes(1)
    expect(f.saved()).toEqual([entry])
    expect(f.broadcast.mock.calls.filter(([channel]) => channel === "kamin:webview:dispose")).toHaveLength(1)
  })

  it("forgets contributed snapshots on permanent owner removal but preserves other owners", () => {
    const broadcast = vi.fn()
    const host = new Webviews(broadcast)
    const states = vi.fn()
    const provider = { resolveWebviewView: (_view: unknown, context: { state: unknown }) => { states(context.state) } }
    for (const owner of ["a", "b"]) {
      host.registerWebviewViewProvider(owner, provider, `/owner/${owner}`, `extension.${owner}`)
      host.persistPanelState(owner, { draft: owner }, `/owner/${owner}`)
    }
    host.disposeForExtension("extension.a", "/owner/a")
    expect(broadcast).toHaveBeenCalledWith("kamin:webviewView:forget", { id: "a", provider: "/owner/a", extensionId: "extension.a" })
    host.registerWebviewViewProvider("a", provider, "/owner/a", "extension.a")
    host.resolveView("a")
    host.resolveView("b")
    expect(states.mock.calls).toEqual([[undefined], [{ draft: "b" }]])
  })
})
