import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import { expect, it, vi } from "vitest"
import { Webviews } from "./webview.js"

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("expected transport item was not emitted")
  return value
}
const message = (body: string): unknown => (JSON.parse(body) as { msg: unknown }).msg

// Execute the production native shim, without CEF or a browser.
function fixture(loading = false, address = { id: "test", owner: "owner", document: "document" }) {
  const source = readFileSync("crates/shell/src/host/webview_shim.rs", "utf8")
  const body = source.split("let body = concat!(")[1]?.split("\n    );")[0] ?? ""
  const script = (source.includes('include_str!("webview_transport.js")')
    ? readFileSync("crates/shell/src/host/webview_transport.js", "utf8")
    : body.split("\n").map(line => line.trim()).filter(line => line.startsWith('"'))
      .map(line => JSON.parse(line.replace(/,$/, "")) as string).join(""))
    .replaceAll("__VIEW__", JSON.stringify(address.id)).replaceAll("__STATE_LIMIT__", "1048576")
    .trim().replace(/^<script>|<\/script>$/g, "")
  const requests: { body: string; finish: (ok: boolean) => void }[] = []
  const synchronousRequests: string[] = []
  const delivered: unknown[] = []
  let domReady = () => { /* replaced by the DOM listener when loading */ }
  const window = { __kaminInitialState: { saved: true }, __kaminDocument: 1,
    __kaminTarget: { owner: address.owner, document: address.document },
    dispatchEvent: (event: { data: unknown }) => { delivered.push(event.data) } } as Record<string, unknown>
  runInNewContext(script, { window, document: { readyState: loading ? "loading" : "complete",
    addEventListener: (_name: string, callback: () => void) => { domReady = callback } },
    MessageEvent: class { data: unknown; constructor(_name: string, init: { data: unknown }) { this.data = init.data } },
    TextEncoder, console, setTimeout, clearTimeout,
    XMLHttpRequest: class {
      status = 200
      responseText = "ok"
      private async = true
      open(_method: string, _url: string, async: boolean) { this.async = async }
      send(body: string) { if (!this.async) synchronousRequests.push(body) }
    },
    fetch: (_url: string, request: { body: string }) => new Promise(resolve => {
      if ((JSON.parse(request.body) as { __kaminReady?: boolean }).__kaminReady) { resolve({ ok: true }); return }
      requests.push({ body: request.body, finish: ok => { resolve({ ok, text: () => Promise.resolve(ok ? "ok" : "rejected") }) } })
    }) })
  const api = (window.acquireVsCodeApi as () => {
    setState: (state: unknown) => unknown; getState: () => unknown; postMessage: (msg: unknown) => void
  })()
  return { api, requests, synchronousRequests, delivered, domReady: () => { domReady() },
    deliver: (batch: unknown[]) => { (window.__kaminDeliver as (batch: unknown[]) => void)(batch) } }
}

it("routes an editor button to its extension handler and confirms the reply only after native dispatch", async () => {
  const publications: { channel: string; payload: unknown }[] = []
  const host = new Webviews((channel, payload) => {
    publications.push({ channel, payload })
    if (channel === "kamin:webview:post") {
      const groups = (payload as { batch: { ids: string[]; targets: Record<string, object>; msg: unknown }[] }).batch
      for (const group of groups) for (const id of group.ids) native.deliver([{ ...group.targets[id], msg: group.msg }])
    }
  })
  const panel = host.createPanel("audit-editor", "Editor", 2, {}, "/audit/extension", undefined, "audit.extension")
  panel.webview.html = "<button>reply</button>"
  const page = required(publications.find(p => p.channel === "kamin:webview:html")).payload as { id: string; owner: string; document: string }
  const native = fixture(false, page)
  let replied: Promise<boolean> | undefined
  const received: unknown[] = []
  panel.webview.onDidReceiveMessage(msg => {
    received.push(msg)
    replied = panel.webview.postMessage({ reply: msg })
  })
  native.api.postMessage({ button: "clicked" })
  const request = required(native.requests[0])
  host.deliverMessage(page.id, message(request.body), page.owner)
  request.finish(true)
  await vi.waitFor(() => { expect(native.delivered).toEqual([{ reply: { button: "clicked" } }]) })
  expect(received).toEqual([{ button: "clicked" }])
  const ack = required(native.requests[1])
  host.deliverMessage(page.id, message(ack.body), page.owner)
  ack.finish(true)
  expect(await replied).toBe(true)
  host.dispose()
})

it("dispatches only envelopes addressed to this document and ACKs after dispatch", async () => {
  const f = fixture()
  f.deliver([{ owner: "owner", document: "old", sequence: 1, msg: "stale" },
    { owner: "owner", document: "document", sequence: 2, msg: "current" }])
  expect(f.delivered).toEqual(["current"])
  required(f.requests[0]).finish(true)
  await vi.waitFor(() => { expect(f.requests).toHaveLength(2) })
  expect(f.requests.map(r => message(r.body))).toContainEqual({ __kaminAck: true,
    owner: "owner", document: "document", sequence: 2, accepted: true })
})

it("bounds the pre-DOM queue and refuses overflow rather than silently acknowledging it", () => {
  const f = fixture(true)
  f.deliver(Array.from({ length: 600 }, (_, i) => ({ owner: "owner", document: "document", sequence: i + 1, msg: i })))
  expect(f.delivered).toHaveLength(0)
  expect(f.requests.some(r => (message(r.body) as { accepted?: boolean } | undefined)?.accepted === false)).toBe(true)
  f.domReady()
  expect(f.delivered.length).toBeLessThanOrEqual(512)
})

it("serializes reverse messages before fetch, so a later request cannot overtake an earlier one", async () => {
  const f = fixture()
  f.api.postMessage("A"); f.api.postMessage("B")
  expect(f.requests).toHaveLength(1)
  expect(JSON.parse(required(f.requests[0]).body)).toMatchObject({ transportSequence: 1, msg: "A" })
  required(f.requests[0]).finish(true)
  await vi.waitFor(() => { expect(f.requests).toHaveLength(2) })
  expect(JSON.parse(required(f.requests[1]).body)).toMatchObject({ transportSequence: 2, msg: "B" })
  required(f.requests[1]).finish(true)
})

it("updates state immediately, coalesces a burst and delivers its final value after delayed ACK", async () => {
  const { api, requests, synchronousRequests } = fixture()
  const started = performance.now()
  expect(() => api.setState("first")).not.toThrow()
  const elapsed = performance.now() - started
  expect(synchronousRequests).toHaveLength(0)
  expect(api.getState()).toBe("first")
  await vi.waitFor(() => { expect(requests).toHaveLength(1) })
  for (let i = 0; i < 100; i++) api.setState({ draft: i })
  expect(api.getState()).toEqual({ draft: 99 })
  expect(requests).toHaveLength(1)
  requests[0]?.finish(true)
  await vi.waitFor(() => { expect(requests).toHaveLength(2) })
  expect(JSON.parse(requests[1]?.body ?? "{}")).toMatchObject({ sequence: 101, state: { draft: 99 } })
  requests[1]?.finish(true)
  console.info(`setState with withheld host ACK: ${elapsed.toFixed(3)} ms; host waits in call: 0`)
})

it("rejects oversized UTF-8 locally without losing the accepted local state", async () => {
  const { api, requests } = fixture()
  const fits = "я".repeat((1048576 - 2) / 2)
  expect(new TextEncoder().encode(JSON.stringify(fits))).toHaveLength(1048576)
  api.setState(fits)
  expect(() => api.setState(`${fits}я`)).toThrow(/snapshot exceeds 1048576 UTF-8 bytes/)
  expect(api.getState()).toBe(fits)
  await vi.waitFor(() => { expect(requests).toHaveLength(1) })
  expect(JSON.parse(requests[0]?.body ?? "{}")).toMatchObject({ sequence: 1, state: fits })
  requests[0]?.finish(true)
})

it("retries a refused snapshot asynchronously and lets a newer draft supersede it", async () => {
  const { api, requests } = fixture()
  api.setState({ draft: "old" })
  await vi.waitFor(() => { expect(requests).toHaveLength(1) })
  requests[0]?.finish(false)
  api.setState(null)
  expect(api.getState()).toBeNull()
  await vi.waitFor(() => { expect(requests).toHaveLength(2) })
  expect(JSON.parse(requests[1]?.body ?? "{}")).toMatchObject({ sequence: 2, state: null })
  requests[1]?.finish(true)
})

it("retries the final draft with a fresh sequence after a failed acknowledgement", async () => {
  const { api, requests } = fixture()
  api.setState({ draft: "final" })
  await vi.waitFor(() => { expect(requests).toHaveLength(1) })
  requests[0]?.finish(false)
  await vi.waitFor(() => { expect(requests).toHaveLength(2) })
  expect(JSON.parse(requests[1]?.body ?? "{}")).toMatchObject({ sequence: 2, state: { draft: "final" } })
  requests[1]?.finish(true)
})
