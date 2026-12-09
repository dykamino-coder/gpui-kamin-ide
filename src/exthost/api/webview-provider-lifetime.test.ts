// A WebviewViewProvider registration owns its resolved view: disposing the
// registration ends the view, and a failed resolve leaves nothing resolved.
import { expect, it } from "vitest"
import { Webviews } from "./webview.js"

interface ViewLike {
  webview: { html: string; onDidReceiveMessage: (fn: (m: unknown) => void) => unknown }
  onDidDispose: (fn: () => void) => unknown
}
interface TokenLike { isCancellationRequested: boolean; onCancellationRequested: (fn: () => void) => unknown }

function host() {
  const sent: { channel: string; payload: Record<string, unknown> }[] = []
  const webviews = new Webviews((channel, payload) => { sent.push({ channel, payload: payload as Record<string, unknown> }); return true })
  return { webviews, sent, html: () => sent.filter((s) => s.channel === "kamin:webviewView:html").map((s) => s.payload.html) }
}

it("ends the resolved view when its provider registration is disposed", () => {
  const { webviews } = host()
  let disposed = 0
  const received: unknown[] = []
  const registration = webviews.registerWebviewViewProvider("audit.view", {
    resolveWebviewView: (view: unknown) => {
      const v = view as ViewLike
      v.onDidDispose(() => { disposed++ })
      v.webview.onDidReceiveMessage((m) => { received.push(m) })
      v.webview.html = "<p>one</p>"
    },
  }, "/ext/audit", "audit.ext")
  webviews.resolveView("audit.view")
  registration.dispose()
  registration.dispose()
  expect(disposed).toBe(1)
  webviews.deliverMessage("audit.view", { late: true })
  expect(received).toEqual([])
})

it("resolves the view again after a provider whose resolve failed", async () => {
  const { webviews, html } = host()
  let attempts = 0
  webviews.registerWebviewViewProvider("audit.flaky", {
    resolveWebviewView: async (view: unknown) => {
      attempts++
      await Promise.resolve()
      if (attempts === 1) throw new Error("temporary")
      ;(view as ViewLike).webview.html = "<p>ready</p>"
    },
  }, "/ext/audit", "audit.ext")
  webviews.resolveView("audit.flaky")
  await new Promise((resolve) => { setTimeout(resolve, 0) })
  webviews.resolveView("audit.flaky")
  await new Promise((resolve) => { setTimeout(resolve, 0) })
  expect(attempts).toBe(2)
  expect(html()).toEqual(["<p>ready</p>"])
})

it("cancels a running resolve when its view is closed", async () => {
  const { webviews } = host()
  let token: TokenLike | undefined
  let cancelled = false
  webviews.registerWebviewViewProvider("audit.slow", {
    resolveWebviewView: (_view: unknown, _context: unknown, t: unknown) => {
      token = t as TokenLike
      token.onCancellationRequested(() => { cancelled = true })
      return new Promise(() => { /* still resolving */ })
    },
  }, "/ext/audit", "audit.ext")
  webviews.resolveView("audit.slow")
  webviews.disposeFromRenderer("audit.slow")
  await Promise.resolve()
  expect(token?.isCancellationRequested).toBe(true)
  expect(cancelled).toBe(true)
})
