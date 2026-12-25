import { describe, expect, it, vi } from "vitest"
import { Webviews } from "./webview.js"

interface View {
  visible: boolean
  onDidChangeVisibility: (listener: () => void) => unknown
  webview: { postMessage: (message: unknown) => Promise<boolean> }
}

describe("round 9 mounted view lifecycle", () => {
  it("inherits hidden visibility on replacement and emits show on return", async () => {
    const host = new Webviews(vi.fn())
    host.registerWebviewViewProvider("form", { resolveWebviewView: vi.fn() })
    host.resolveView("form")
    host.updateViewState("form", false, false)
    let replacement!: View
    const visibility = vi.fn()
    host.registerWebviewViewProvider("form", { resolveWebviewView: view => {
      replacement = view as View
      replacement.onDidChangeVisibility(visibility)
    } })
    expect(replacement.visible).toBe(false)
    expect(await replacement.webview.postMessage("hidden")).toBe(false)
    host.updateViewState("form", true, true)
    expect(replacement.visible).toBe(true)
    expect(visibility).toHaveBeenCalledTimes(1)
  })

  it("returns the registration after a failed mounted resolve and permits retry", () => {
    const host = new Webviews(vi.fn())
    host.registerWebviewViewProvider("form", { resolveWebviewView: vi.fn() })
    host.resolveView("form")
    let ready = false
    const resolve = vi.fn(() => { if (!ready) throw new Error("service not initialized") })
    let registration: { dispose: () => void } | undefined
    expect(() => { registration = host.registerWebviewViewProvider("form", { resolveWebviewView: resolve }) }).not.toThrow()
    ready = true
    host.resolveView("form")
    expect(resolve).toHaveBeenCalledTimes(2)
    registration?.dispose()
    expect(() => { host.resolveView("form") }).toThrow("not registered")
  })

  it("flushes an acknowledged clear over an older archive on clean disposal", () => {
    const archive = new Map<string, unknown>()
    const store = { load: () => [], save: vi.fn(), loadViewState: (key: string) => archive.get(key),
      saveViewState: (key: string, value: unknown) => { archive.set(key, value) } }
    const host = new Webviews(vi.fn(), undefined, store)
    for (let index = 0; index < 10; index++) {
      const id = `form-${String(index)}`
      host.registerWebviewViewProvider(id, { resolveWebviewView: vi.fn() }, "/owner", "owner")
      expect(host.persistPanelState(id, { draft: index }, "/owner")).toBe(true)
    }
    expect([...archive.values()]).toContainEqual({ draft: 0 })
    host.resolveView("form-0")
    expect(host.persistPanelState("form-0", undefined, "/owner", false)).toBe(true)
    host.dispose()
    const fresh = new Webviews(vi.fn(), undefined, store)
    const states: unknown[] = []
    fresh.registerWebviewViewProvider("form-0", { resolveWebviewView: (_view, context) => { states.push(context.state) } }, "/owner", "owner")
    fresh.resolveView("form-0")
    expect(states).toEqual([undefined])
    fresh.dispose()
  })

  it("reports a failed archive, attempts other forms and retries retained values", () => {
    let writable = false
    const save = vi.fn((key: string) => {
      if (!writable && key.includes('"first"')) throw new Error("archive unavailable")
    })
    const host = new Webviews(vi.fn(), undefined, { load: () => [], save: vi.fn(), saveViewState: save })
    for (const id of ["first", "second"]) {
      host.registerWebviewViewProvider(id, { resolveWebviewView: vi.fn() }, "/owner", "owner")
      expect(host.persistPanelState(id, { draft: id }, "/owner")).toBe(true)
    }
    expect(host.flushState()).toBe(false)
    expect(save).toHaveBeenCalledTimes(2)
    writable = true
    expect(host.flushState()).toBe(true)
    expect(save).toHaveBeenCalledTimes(4)
    host.dispose()
  })
})
