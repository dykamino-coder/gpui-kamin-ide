import { expect, it, vi } from "vitest"
import { Webviews } from "./webview.js"

interface Page { html: string; postMessage: (message: unknown) => Promise<boolean> }

/** A side panel that is on the screen, then hidden. */
function hidden(retained: boolean) {
  const sent: Record<string, unknown>[] = []
  const views = new Webviews((channel, value) => { if (channel === "kamin:webview:post") sent.push(value as Record<string, unknown>); return true })
  let webview!: Page
  views.registerWebviewViewProvider("form", { resolveWebviewView(view) { webview = (view as { webview: Page }).webview } },
    "/audit", "audit.owner", undefined, retained)
  views.resolveView("form")
  webview.html = "page"
  views.updateViewState("form", false, false)
  return { views, webview, sent }
}

it("a page kept while hidden gets the answer it waits for", async () => {
  const { views, webview, sent } = hidden(true)
  try {
    const taken = webview.postMessage("answer")
    await vi.waitFor(() => { expect(sent).toHaveLength(1) })
    const { batch } = sent[0] as { batch: { targets: Record<string, { owner: string }> }[] }
    const form = batch[0]?.targets.form
    views.deliverMessage("form", { __kaminAck: true, ...form, accepted: true }, form?.owner)
    await expect(taken).resolves.toBe(true)
  } finally { views.dispose() }
})

it("a restarted host is told that the page it resolves is hidden, and when it is shown", () => {
  const views = new Webviews(() => true)
  const seen: boolean[] = []
  views.registerWebviewViewProvider("form", { resolveWebviewView(view) {
    const page = view as { visible: boolean; onDidChangeVisibility: (heard: () => void) => void }
    seen.push(page.visible)
    page.onDidChangeVisibility(() => { seen.push(page.visible) })
  } }, "/audit", "audit.owner", undefined, true)
  try {
    views.resolveView("form", undefined, true)
    views.updateViewState("form", true, true)
    expect(seen).toEqual([false, true])
  } finally { views.dispose() }
})

it("a hidden page that is not kept refuses at once", async () => {
  const { views, webview, sent } = hidden(false)
  try {
    await expect(webview.postMessage("answer")).resolves.toBe(false)
    expect(sent).toEqual([])
  } finally { views.dispose() }
})

it("an outdated page is told of to the program, and ends it itself, behind what it missed", async () => {
  const marks: unknown[] = []
  const posts: unknown[] = []
  const views = new Webviews((channel, value) => {
    if (channel === "kamin:webviewView:outdated") marks.push((value as { id: string; mark: number }).id, (value as { mark: number }).mark)
    if (channel === "kamin:webview:post") for (const { msg } of (value as { batch: { msg: unknown }[] }).batch) posts.push(msg)
    return true
  })
  let webview!: Page & { outdated: boolean }
  views.registerWebviewViewProvider("chat", { resolveWebviewView(view) { webview = (view as { webview: typeof webview }).webview } },
    "/audit", "audit.owner", undefined, true)
  try {
    views.resolveView("chat")
    webview.html = "page"
    webview.outdated = false
    expect(webview.outdated).toBe(false)
    webview.outdated = true
    webview.outdated = true
    expect(marks).toEqual(["chat", 1])
    void webview.postMessage("missed")
    webview.outdated = false
    await vi.waitFor(() => { expect(posts).toEqual(["missed", { __kaminCurrent: 1 }]) })
    views.disposeFromRenderer("chat")
    webview.outdated = true
    expect(marks, "a page that is gone has no picture").toEqual(["chat", 1])
  } finally { views.dispose() }
})
