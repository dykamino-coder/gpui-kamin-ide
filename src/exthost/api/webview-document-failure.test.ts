import { expect, it, vi } from "vitest"
import { Webviews } from "./webview.js"

it.each(["editor", "sidebar"])("ignores a terminal failure from a superseded %s document", async kind => {
  vi.useFakeTimers()
  const publications: { channel: string; value: Record<string, unknown> }[] = []
  const views = new Webviews((channel, value) => { publications.push({ channel, value: value as Record<string, unknown> }); return true })
  let webview!: { html: string; postMessage: (message: unknown) => Promise<boolean>; onDidReceiveMessage: (fn: (message: unknown) => void) => unknown }
  let id = "webview-1"
  const messages: unknown[] = []
  try {
    if (kind === "editor") webview = views.createPanel("form", "form", 1, {}).webview
    else {
      id = "audit.form"
      views.registerWebviewViewProvider(id, { resolveWebviewView(view) { webview = (view as { webview: typeof webview }).webview } }, "/audit", "audit.owner")
      views.resolveView(id)
    }
    webview.onDidReceiveMessage(message => messages.push(message))
    webview.html = "first"
    const first = publications.at(-1)?.value
    if (!first) throw new Error("first document missing")
    webview.html = "second"
    const second = publications.at(-1)?.value
    if (!second) throw new Error("second document missing")
    expect(first.document).not.toBe(second.document)
    const failure = (document: unknown) => views.deliverMessage(id, { __kaminTransportFailed: true, document, reason: "offline" }, second.owner as string)
    expect(failure(second.document)).toBe(true)
    expect(messages).toHaveLength(1)
    // A late old-page failure must neither replace the failed-document marker nor
    // notify the new provider. Repeating the current failure remains idempotent.
    expect(failure(first.document)).toBe(false)
    expect(failure(second.document)).toBe(true)
    expect(messages).toHaveLength(1)
    await expect(webview.postMessage("must not execute")).resolves.toBe(false)
    webview.html = "third"
    const posted = webview.postMessage("new document")
    await vi.advanceTimersByTimeAsync(1)
    const frame = publications.filter(p => p.channel === "kamin:webview:post").at(-1)?.value as unknown as {
      batch: { targets: Record<string, { owner: string; document: string; sequence: number }> }[]
    }
    const target = frame.batch[0]?.targets[id]
    if (!target) throw new Error("post target missing")
    expect(views.deliverMessage(id, { __kaminAck: true, ...target, accepted: true }, target.owner)).toBe(true)
    await expect(posted).resolves.toBe(true)
  } finally { views.dispose(); vi.useRealTimers() }
})
