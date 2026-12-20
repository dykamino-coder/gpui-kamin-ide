import { readFileSync } from "node:fs"
import { expect, it, vi } from "vitest"
import { Uri } from "./shared.js"
import { fixture } from "./webview-shim-fixture.js"
import type { WebviewOptions } from "./webview-types.js"
import { Webviews } from "./webview.js"

interface View { webview: { html: string; options: WebviewOptions; postMessage: (message: unknown) => Promise<boolean> } }

it("passes the public options setter wire to the native resource-grant contract without changing HTML", () => {
  const wire: unknown = JSON.parse(readFileSync(new URL("./webview-options-wire.json", import.meta.url), "utf8"))
  const sent: { channel: string; payload: unknown }[] = []
  const host = new Webviews((channel, payload) => { sent.push({ channel, payload }) })
  host.registerWebviewViewProvider("audit-options-wire", { resolveWebviewView(value) {
    const view = value as View
    view.webview.html = "unchanged"
    view.webview.options = { localResourceRoots: [Uri.file("/audit/resources")] }
  } }, "/audit/provider", "audit.extension")
  host.resolveView("audit-options-wire")
  const options = sent.find(p => p.channel === "kamin:webviewView:options")
  // URI.fsPath is platform-specific; the receiver fixture uses the same path contract.
  expect(options?.payload).toMatchObject({ ...(wire as object), localResourceRoots: [Uri.file("/audit/resources").fsPath] })
  expect(sent.filter(p => p.channel === "kamin:webviewView:html")).toHaveLength(1)
  host.dispose()
})

it("keeps contributed-view delivery addressed to the loaded document after identical HTML", async () => {
  const sent: { channel: string; payload: unknown }[] = []
  const host = new Webviews((channel, payload) => { sent.push({ channel, payload }) })
  let view: View | undefined
  host.registerWebviewViewProvider("same-contributed", { resolveWebviewView(value) {
    view = value as View
    view.webview.html = "<button>same</button>"
  } }, "/audit/provider", "audit.extension")
  host.resolveView("same-contributed")
  const page = sent.find(p => p.channel === "kamin:webviewView:html")?.payload as { id: string; owner: string; document: string }
  const native = fixture(false, page)
  if (!view) throw new Error("provider was not resolved")
  const unchanged = view.webview.html
  view.webview.html = unchanged
  const result = view.webview.postMessage("after identical HTML")
  await vi.waitFor(() => { expect(sent.some(p => p.channel === "kamin:webview:post")).toBe(true) })
  const post = sent.find(p => p.channel === "kamin:webview:post")?.payload as { batch: { targets: Record<string, object>; msg: unknown }[] }
  for (const group of post.batch) native.deliver([{ ...group.targets[page.id], msg: group.msg }])
  expect(native.delivered).toEqual(["after identical HTML"])
  const ack = native.requests[0]
  if (!ack) throw new Error("missing native ACK")
  // The shell forwards each ACK of the page's batch to the host (webview_acks.rs).
  for (const a of (JSON.parse(ack.body) as { __kaminAcks: object[] }).__kaminAcks) {
    host.deliverMessage(page.id, { __kaminAck: true, ...a }, page.owner)
  }
  ack.finish(true)
  expect(await result).toBe(true)
  host.dispose()
})

it("disposes serializer-restored panels when their owning extension is disabled", async () => {
  const sent: { channel: string; payload: unknown }[] = []
  const host = new Webviews((channel, payload) => { sent.push({ channel, payload }) }, undefined, {
    load: () => [{ extensionId: "audit.extension", viewType: "audit.restore", title: "Restored", state: { draft: "saved" } }], save: () => { /* in-memory fixture */ },
  })
  host.registerSerializer("audit.restore", { deserializeWebviewPanel() { /* restored without rewriting HTML */ } }, "/audit/provider", "audit.extension")
  host.restore()
  await vi.waitFor(() => { expect(sent.some(p => p.channel === "kamin:webview:create")).toBe(true) })
  host.disposeForExtension("audit.extension", "/audit/provider")
  expect(sent.filter(p => p.channel === "kamin:webview:dispose")).toHaveLength(1)
  host.dispose()
})
