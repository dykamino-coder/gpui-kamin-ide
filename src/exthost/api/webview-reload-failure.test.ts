import { expect, it, vi } from "vitest"
import { Webviews } from "./webview.js"

it.each(["editor", "sidebar"])("a reloaded %s answers immediately after terminal reverse refusal", async kind => {
  vi.useFakeTimers()
  const publications: { channel: string; value: Record<string, unknown> }[] = []
  const views = new Webviews((channel, value) => { publications.push({ channel, value: value as Record<string, unknown> }); return true })
  let webview!: { html: string; postMessage: (message: unknown) => Promise<boolean> }
  let id = "webview-1"
  try {
    if (kind === "editor") webview = views.createPanel("chat", "chat", 1, {}).webview
    else {
      id = "audit.chat"
      views.registerWebviewViewProvider(id, { resolveWebviewView(view) { webview = (view as { webview: typeof webview }).webview } }, "/audit", "audit.owner")
      views.resolveView(id)
      views.updateViewState(id, true, true)
    }
    webview.html = "chat"
    const page = publications.at(-1)?.value as { owner: string; document: string }
    const loaded = (epoch: number, document = page.document) => views.deliverMessage(id, { __kaminLoaded: true, document, epoch }, page.owner)
    const failed = (epoch: number) => views.deliverMessage(id, { __kaminTransportFailed: true, document: page.document, epoch, reason: "delivery refused" }, page.owner)
    loaded(10)
    failed(10)
    await expect(webview.postMessage("old reply")).resolves.toBe(false)
    // Neither an ordinary queued request nor a duplicate readiness revives failure.
    views.deliverMessage(id, { kind: "invoke", channel: "view:start" }, page.owner)
    loaded(10)
    await expect(webview.postMessage("still failed")).resolves.toBe(false)
    const wrongRevision = loaded(11, "superseded HTML")
    await expect(webview.postMessage("wrong revision")).resolves.toBe(false)
    expect(loaded(11)).toBe(true)
    // A late old-page refusal must not close the reloaded page's reply queue.
    const lateFailure = failed(10)
    const reply = webview.postMessage("restored transcript")
    await vi.advanceTimersByTimeAsync(1)
    const frame = publications.filter(p => p.channel === "kamin:webview:post").at(-1)?.value as unknown as {
      batch: { targets: Record<string, { owner: string; document: string; sequence: number }> }[]
    } | undefined
    const target = frame?.batch[0]?.targets[id]
    expect(target, "reload's first reply reaches the native page without an ACK timeout").toBeDefined()
    if (!target) return
    views.deliverMessage(id, { __kaminAck: true, ...target, accepted: true }, page.owner)
    await expect(reply).resolves.toBe(true)
    expect(wrongRevision).toBe(false)
    expect(lateFailure).toBe(false)
    failed(11)
    loaded(11)
    await expect(webview.postMessage("same epoch remains terminal")).resolves.toBe(false)
  } finally { views.dispose(); vi.useRealTimers() }
})
