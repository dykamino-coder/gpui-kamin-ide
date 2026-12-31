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

it("can show and close under another page's full post quota, releasing its document", () => {
  const { views, modal, ends, told } = open()
  modal.webview.html = "review"
  const html = told("kamin:webview:html")[0]
  if (!html) throw new Error("Expected the modal document before acknowledging it")
  const { owner, document } = html
  views.deliverMessage(ID, { __kaminLoaded: true, document, epoch: 1 }, String(owner))
  const records = (views as unknown as { posts: { documents: { owners: Map<string, unknown> } } }).posts.documents.owners
  expect(records.size).toBe(1)
  const neighbor = views.createModal("other", "other", {}, "/other", "pub.ext")
  for (let i = 0; i < 512; i++) void neighbor.webview.postMessage({ i })
  modal.show({ width: 450, height: 300 })
  views.updateViewState(ID, true, true)
  modal.closable = false
  modal.dispose()
  expect(ends).toEqual(["disposed"])
  expect(told("kamin:webview:dispose")).toHaveLength(1)
  expect(records.size).toBe(0)
  views.disposeFromRenderer("webview-2")
})

it("invalidates modal owners on shell disconnect without disposing editor panels", () => {
  const { views, ends } = open()
  const editor = views.createPanel("editor", "kept", 1, {})
  const disposed = vi.fn()
  editor.onDidDispose(disposed)
  views.updateViewState(ID, true, true)
  views.disconnectModals()
  expect(ends).toEqual(["disposed"])
  expect(disposed).not.toHaveBeenCalled()
  editor.dispose()
})
