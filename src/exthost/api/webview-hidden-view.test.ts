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

it("a hidden page that is not kept refuses at once", async () => {
  const { views, webview, sent } = hidden(false)
  try {
    await expect(webview.postMessage("answer")).resolves.toBe(false)
    expect(sent).toEqual([])
  } finally { views.dispose() }
})
