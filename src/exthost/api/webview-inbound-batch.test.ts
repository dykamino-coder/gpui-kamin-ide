import { expect, it, vi } from "vitest"
import { Webviews } from "./webview.js"

// The shell hands a page's queued frames over in one round trip. They reach the
// extension in order, each with its own answer, as one request per frame did.

interface Page { html: string; onDidReceiveMessage: (fn: (message: unknown) => void) => unknown }

function sidebar() {
  const publications: { value: Record<string, unknown> }[] = []
  const views = new Webviews((_channel, value) => { publications.push({ value: value as Record<string, unknown> }); return true })
  let webview!: Page
  const id = "audit.batch"
  views.registerWebviewViewProvider(id, { resolveWebviewView(resolved) {
    webview = (resolved as { webview: Page }).webview
  } }, "/audit", "audit.owner")
  views.resolveView(id)
  const messages: unknown[] = []
  webview.onDidReceiveMessage(message => messages.push(message))
  webview.html = "page"
  const page = publications.at(-1)?.value as { owner: string }
  return { views, id, owner: page.owner, messages }
}

it("queued frames reach the extension in order, one answer each", () => {
  const f = sidebar()
  try {
    const frames = [{ kind: "invoke", n: 1 }, { kind: "invoke-diagnostic", n: 2 }, { kind: "send", n: 3 }]
    expect(f.views.deliverMessages(f.id, frames, f.owner)).toEqual([true, true, true])
    expect(f.messages).toEqual(frames)
    // A frame of another owner is refused on its own; the rest still arrive.
    expect(f.views.deliverMessages(f.id, [{ n: 4 }], "another owner")).toEqual([false])
  } finally { f.views.dispose() }
})

it("a frame whose delivery throws ends the answer: it and the rest are sent again", () => {
  const f = sidebar()
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined)
  try {
    const deliver = f.views.deliverMessage.bind(f.views)
    vi.spyOn(f.views, "deliverMessage").mockImplementation((id, msg, owner) => {
      if ((msg as { n?: number }).n === 2) throw new Error("synthetic delivery failure")
      return deliver(id, msg, owner)
    })
    expect(f.views.deliverMessages(f.id, [{ n: 1 }, { n: 2 }, { n: 3 }], f.owner)).toEqual([true])
    expect(f.messages).toEqual([{ n: 1 }])
  } finally { error.mockRestore(); f.views.dispose() }
})
