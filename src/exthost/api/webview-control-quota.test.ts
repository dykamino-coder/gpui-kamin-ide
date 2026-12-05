// Controls share admission with posts; a refused setter must be atomic.
import { describe, expect, it, vi } from "vitest"
import { Webviews } from "./webview.js"

const tick = () => new Promise<void>(resolve => setImmediate(resolve))

describe("webview publication admission", () => {
  it("revokes a full owner on workspace change and extension unload", async () => {
    let root = "A"
    let change!: (root: string | null) => void
    const views = new Webviews(vi.fn(), { getFolderPath: () => root,
      onDidChangeFolder: fn => { change = fn; return () => { /* done */ } } })
    for (const action of ["workspace", "unload"]) {
      const panel = views.createPanel("quota", "initial", 1, {}, "/owner", undefined, "ext.owner")
      const disposed = vi.fn()
      panel.onDidDispose(disposed)
      const pending = panel.webview.postMessage("hold")
      for (let i = 0; i < 512; i++) {
        try { panel.title = String(i) } catch { break }
      }
      if (action === "workspace") {
        root = "B"
        expect(() => { change(root) }).not.toThrow()
      } else expect(() => { views.disposeForExtension("ext.owner", "/owner") }).not.toThrow()
      expect(disposed).toHaveBeenCalledOnce()
      await expect(pending).resolves.toBe(false)
      const neighbor = views.createPanel("neighbor", "ready", 1, {})
      neighbor.webview.html = "new project is active"
      expect(neighbor.webview.html).toBe("new project is active")
      neighbor.dispose()
    }
    views.dispose()
  })

  it("bounds mixed controls and posts and leaves a refused setter unchanged", async () => {
    const bc = vi.fn()
    const views = new Webviews(bc)
    const panel = views.createPanel("quota", "initial", 1, {})
    panel.webview.html = "initial"
    const pending = panel.webview.postMessage("hold")
    let admitted = 0
    for (; admitted < 1024; admitted++) {
      try { panel.title = `title-${admitted}` } catch (error) {
        expect(error).toBeInstanceOf(RangeError)
        break
      }
    }
    expect(admitted).toBeLessThan(512)
    const title = panel.title
    expect(() => { panel.title = "refused" }).toThrow(RangeError)
    expect(panel.title).toBe(title)
    expect(() => { panel.webview.html = "refused" }).toThrow(RangeError)
    expect(panel.webview.html).toBe("initial")
    const options = panel.webview.options
    expect(() => { panel.webview.options = { enableScripts: true } }).toThrow(RangeError)
    expect(panel.webview.options).toEqual(options)
    const column = panel.viewColumn
    expect(() => { panel.reveal(2) }).toThrow(RangeError)
    expect(panel.viewColumn).toBe(column)
    expect(() => { panel.dispose() }).toThrow(RangeError)
    expect(panel.visible).toBe(true)
    await expect(panel.webview.postMessage("refused")).resolves.toBe(false)
    // Renderer close cancels the owner and releases every reservation.
    views.disposeFromRenderer("webview-1")
    await expect(pending).resolves.toBe(false)
    const next = views.createPanel("quota", "next", 1, {})
    next.webview.html = "accepted"
    expect(next.webview.html).toBe("accepted")
    await tick()
  })

  it("accounts UTF-8 control bytes and releases them on the real document ACK", async () => {
    const bc = vi.fn()
    const views = new Webviews(bc)
    const panel = views.createPanel("quota", "initial", 1, {})
    const pending = panel.webview.postMessage("hold")
    // Each title is >8 MiB in UTF-8, although its JS length is <3 MiB.
    const title = "界".repeat(3_000_000)
    let admitted = 0
    for (; admitted < 20; admitted++) {
      try { panel.title = title } catch (error) {
        expect(error).toBeInstanceOf(RangeError)
        break
      }
    }
    expect(admitted).toBeGreaterThan(0)
    expect(admitted).toBeLessThan(8)
    await tick()
    const frame = bc.mock.calls.find(call => call[0] === "kamin:webview:post")
    const target = (frame?.[1] as { batch: { targets: Record<string, object> }[] }).batch[0]?.targets["webview-1"]
    views.deliverMessage("webview-1", { __kaminAck: true, ...target, accepted: true }, (target as { owner: string }).owner)
    await expect(pending).resolves.toBe(true)
    expect(() => { panel.title = title }).not.toThrow()
    panel.dispose()
  })
})
