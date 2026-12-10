import { expect, it, vi } from "vitest"
import { createBridgeTransport } from "../../../extensions/claude-bridge/browser-client/src/transport.js"
import { fixture } from "./webview-shim-fixture.js"
import { Webviews } from "./webview.js"

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("expected transport item was not emitted")
  return value
}
const message = (body: string): unknown => (JSON.parse(body) as { msg: unknown }).msg
// What the shell forwards to the host for one ACK batch request (webview_acks.rs).
const acks = (body: string): { __kaminAck: true; owner: string; document: string; sequence: number; accepted: boolean }[] =>
  ((JSON.parse(body) as { __kaminAcks?: { owner: string; document: string; sequence: number; accepted: boolean }[] }).__kaminAcks ?? [])
    .map(a => ({ __kaminAck: true as const, owner: a.owner, document: a.document, sequence: a.sequence, accepted: a.accepted }))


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
  for (const a of acks(ack.body)) host.deliverMessage(page.id, a, page.owner)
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
  expect(f.requests.flatMap(r => acks(r.body))).toEqual([
    { __kaminAck: true, owner: "owner", document: "old", sequence: 1, accepted: false },
    { __kaminAck: true, owner: "owner", document: "document", sequence: 2, accepted: true }])
})

it("a repeated envelope is dispatched once and its ACKs cost a request or two, not one each (field: 2335 ACK POSTs of sequence 33940 in 2 s)", async () => {
  const f = fixture()
  const repeat = { owner: "owner", document: "document", sequence: 33940, msg: "frame 33940" }
  for (let i = 0; i < 2335; i++) f.deliver([repeat])
  f.deliver([{ owner: "owner", document: "document", sequence: 33941, msg: "invoke reply behind it" }])
  expect(f.delivered).toEqual(["frame 33940", "invoke reply behind it"])
  // One ACK request in flight; everything else gathered for the next one.
  expect(f.requests).toHaveLength(1)
  required(f.requests[0]).finish(true)
  await vi.waitFor(() => { expect(f.requests).toHaveLength(2) })
  required(f.requests[1]).finish(true)
  await new Promise(resolve => setTimeout(resolve, 10))
  expect(f.requests).toHaveLength(2)
  const all = f.requests.flatMap(r => acks(r.body))
  expect(all).toHaveLength(2336)
  expect(all.every(a => a.accepted)).toBe(true)
})

it("a burst of keys typed during one write goes as one request (one disk write in the shell)", async () => {
  const f = fixture()
  f.api.postMessage({ key: 0 })
  for (let i = 1; i <= 32; i++) f.api.postMessage({ key: i })
  expect(f.requests).toHaveLength(1)
  required(f.requests[0]).respond("ok")
  await vi.waitFor(() => { expect(f.requests).toHaveLength(2) })
  const batch = JSON.parse(required(f.requests[1]).body) as { __view: string; document: number; __kaminFrames: { transportSequence: number; msg: unknown }[] }
  expect(batch.__view).toBe("test")
  expect(batch.__kaminFrames.map(frame => frame.transportSequence)).toEqual(Array.from({ length: 32 }, (_, i) => i + 2))
  expect(batch.__kaminFrames.map(frame => frame.msg)).toEqual(Array.from({ length: 32 }, (_, i) => ({ key: i + 1 })))
  required(f.requests[1]).respond("ok")
  f.api.postMessage({ key: 33 })
  await vi.waitFor(() => { expect(f.requests).toHaveLength(3) })
  expect(JSON.parse(required(f.requests[2]).body)).toMatchObject({ transportSequence: 34, msg: { key: 33 } })
})

it("a late host answer never starts a second request for the page's head frame", () => {
  const f = fixture()
  f.api.postMessage("head")
  for (let i = 0; i < 100; i++) f.complete(1, "ok")
  expect(f.requests).toHaveLength(1)
})

it("bounds the pre-DOM queue and refuses overflow rather than silently acknowledging it", () => {
  const f = fixture(true)
  f.deliver(Array.from({ length: 600 }, (_, i) => ({ owner: "owner", document: "document", sequence: i + 1, msg: i })))
  expect(f.delivered).toHaveLength(0)
  expect(f.requests.some(r => acks(r.body).some(a => !a.accepted))).toBe(true)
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

it("carries a 1.5 MiB attachment and retries a refused POST without losing FIFO or its sequence", async () => {
  const f = fixture()
  let receive: (frame: unknown) => void = () => { throw new Error("transport has not subscribed") }
  const bridge = createBridgeTransport({ postMessage: value => { f.api.postMessage(value) },
    getState: () => f.api.getState(), setState: value => f.api.setState(value),
    onHostMessage: callback => { receive = callback; return () => { receive = () => { throw new Error("transport unsubscribed") } } } })
  const base64 = Buffer.alloc(1.5 * 1024 * 1024, 65).toString("base64")
  const result = bridge.inv("save-dropped-file", base64, "audit.pdf", "audit-operation")
  try {
    const first = required(f.requests[0])
    expect(message(first.body)).toMatchObject({ kind: "invoke", id: 1,
      channel: "save-dropped-file", args: [base64, "audit.pdf", "audit-operation"] })
    first.finish(false)
    await vi.waitFor(() => { expect(f.requests).toHaveLength(2) })
    // The retry carries the same frame under the same sequence, with what queued meanwhile.
    const retry = JSON.parse(required(f.requests[1]).body) as { __kaminFrames: unknown[] }
    expect(retry.__kaminFrames[0]).toEqual(JSON.parse(first.body))
    expect(retry.__kaminFrames[1]).toMatchObject({ transportSequence: 2,
      msg: { kind: "invoke-diagnostic", stage: "renderer-sent" } })
    required(f.requests[1]).finish(true)
  } finally {
    receive({ kind: "invoke-reply", id: 1, generation: bridge.generation, ok: true, result: "saved.pdf" })
    await result
  }
})

it("does not reserve a transport sequence for an unserializable message", () => {
  const f = fixture()
  const circular: { self?: unknown } = {}; circular.self = circular
  expect(() => { f.api.postMessage(circular) }).toThrow()
  f.api.postMessage("valid")
  expect(JSON.parse(required(f.requests[0]).body)).toMatchObject({ transportSequence: 1, msg: "valid" })
  required(f.requests[0]).finish(true)
})

it("keeps the loaded document address across identical HTML assignments", async () => {
  const publications: { channel: string; payload: unknown }[] = []
  const host = new Webviews((channel, payload) => { publications.push({ channel, payload }) })
  const panel = host.createPanel("same-html", "Same", 1, {})
  panel.webview.html = "<button>same</button>"
  const page = required(publications.find(p => p.channel === "kamin:webview:html")).payload as { id: string; owner: string; document: string }
  const native = fixture(false, page)
  const unchanged = panel.webview.html
  panel.webview.html = unchanged
  const result = panel.webview.postMessage("after identical HTML")
  await vi.waitFor(() => { expect(publications.some(p => p.channel === "kamin:webview:post")).toBe(true) })
  const post = required(publications.find(p => p.channel === "kamin:webview:post")).payload as { batch: { targets: Record<string, object>; msg: unknown }[] }
  for (const group of post.batch) native.deliver([{ ...group.targets[page.id], msg: group.msg }])
  expect(native.delivered).toEqual(["after identical HTML"])
  const ack = required(native.requests[0])
  for (const a of acks(ack.body)) host.deliverMessage(page.id, a, page.owner)
  ack.finish(true)
  expect(await result).toBe(true)
  host.dispose()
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
