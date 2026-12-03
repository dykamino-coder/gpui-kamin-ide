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
    const entries = ["first", "second"].map((viewType) => ({ viewType, title: viewType, state: { form: viewType } }))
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
    const entry = { viewType: "form", title: "Form", state: { value: 42 } }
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
    await new Promise((resolve) => setImmediate(resolve))
    expect(f.saved()).toEqual([entry])
    f.host.restore()
    f.host.restore()
    expect(deserialize).toHaveBeenCalledTimes(2)
    expect(f.saved()).toEqual([entry])
    finish?.()
    await new Promise((resolve) => setImmediate(resolve))
    f.host.restore()
    expect(deserialize).toHaveBeenCalledTimes(2)
    expect(f.saved()).toEqual([entry])
    const creates = f.broadcast.mock.calls.filter(([channel]) => channel === "kamin:webview:create")
    expect(creates).toHaveLength(2)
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
})
