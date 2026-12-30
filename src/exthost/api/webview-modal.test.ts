// A modal of the program with a page of the extension: what goes over the wire and
// what the extension hears.
import { describe, expect, it, vi } from "vitest"
import { Webviews } from "./webview.js"

const ID = "webview-1"

function open(options = {}) {
  const sent = vi.fn()
  const views = new Webviews(sent)
  const modal = views.createModal("bring", "Bring your setup", options, "C:/ext", "pub.ext")
  const ends: string[] = []
  modal.onDidDispose(end => ends.push(end))
  const told = (channel: string) => sent.mock.calls.filter(([name]) => name === channel).map(([, payload]) => payload as Record<string, unknown>)
  return { views, modal, ends, told }
}

describe("kaminide.window.createModal", () => {
  it("announces a page nobody sees until it asks to be shown", async () => {
    const { modal, told } = open()
    modal.webview.html = "<p>Hello</p>"
    expect(told("kamin:webview:create")).toEqual([expect.objectContaining({ id: ID, kind: "modal", closable: true, ownerExtId: "pub.ext" })])
    expect(told("kamin:webview:html")).toHaveLength(1)
    expect(told("kamin:webview:modal")).toEqual([])
    expect(modal.visible).toBe(false)
    // It may talk to its page before that, to load and measure it.
    const sent = modal.webview.postMessage({ items: 28 })
    expect(await Promise.race([sent, Promise.resolve("on its way")])).toBe("on its way")
  })

  it("asks once for a size, and again only for another", () => {
    const { modal, told } = open()
    modal.show({ width: 560, height: 419.2 })
    modal.show({ width: 560, height: 420 })
    modal.show({ width: 560, height: 300 })
    expect(told("kamin:webview:modal").map(({ width, height }) => [width, height])).toEqual([[560, 420], [560, 300]])
    expect(() => { modal.show({ width: 0, height: 10 }) }).toThrow(TypeError)
    expect(() => { modal.show({ width: Number.NaN, height: 10 }) }).toThrow(TypeError)
  })

  it("says when it may not be closed, and with every change its whole state", () => {
    const { modal, told } = open()
    modal.show({ width: 400, height: 200 })
    modal.closable = false
    modal.closable = false
    expect(told("kamin:webview:modal").at(-1)).toMatchObject({ width: 400, height: 200, closable: false, title: "Bring your setup" })
    expect(told("kamin:webview:modal")).toHaveLength(2)
  })

  it("hears that it is seen and that the person closed it", async () => {
    const { views, modal, ends, told } = open()
    const seen: boolean[] = []
    modal.onDidChangeVisibility(visible => seen.push(visible))
    views.updateViewState(ID, true, true)
    expect(modal.visible).toBe(true)
    views.disposeFromRenderer(ID)
    expect([seen, ends, modal.visible]).toEqual([[true], ["closed"], false])
    // The shell closed it: it is not told to.
    expect(told("kamin:webview:dispose")).toEqual([])
    expect(await modal.webview.postMessage({})).toBe(false)
    modal.show({ width: 10, height: 10 })
    expect(told("kamin:webview:modal")).toEqual([])
  })

  it("tells an unseen end from an answer", () => {
    const { views, ends } = open()
    views.disposeFromRenderer(ID)
    expect(ends).toEqual(["unshown"])
  })

  it("goes with its extension", () => {
    const { views, ends, told } = open()
    views.updateViewState(ID, true, true)
    views.disposeForExtension("another.ext")
    expect(ends).toEqual([])
    views.disposeForExtension("pub.ext")
    expect(ends).toEqual(["disposed"])
    expect(told("kamin:webview:dispose")).toEqual([expect.objectContaining({ id: ID })])
  })
})