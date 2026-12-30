import { expect, it, vi } from "vitest"
import { Webviews } from "./webview.js"

interface Page { html: string; postMessage: (message: unknown) => Promise<boolean>; onDidReceiveMessage: (fn: (message: unknown) => void) => unknown }

function sidebar(extension = "audit.owner") {
  const publications: { channel: string; value: Record<string, unknown> }[] = []
  const views = new Webviews((channel, value) => { publications.push({ channel, value: value as Record<string, unknown> }); return true })
  let webview!: Page
  let view!: { visible: boolean }
  const id = "audit.form"
  views.registerWebviewViewProvider(id, { resolveWebviewView(resolved) {
    view = resolved as { visible: boolean }
    webview = (resolved as { webview: Page }).webview
  } }, "/audit", extension)
  views.resolveView(id)
  const messages: unknown[] = []
  webview.onDidReceiveMessage(message => messages.push(message))
  webview.html = "page"
  const page = publications.at(-1)?.value as { owner: string; document: string }
  return { views, webview, view: () => view, id, page, messages }
}

it("a closing page settles its pending posts at once and its extension sees it hidden", async () => {
  vi.useFakeTimers()
  const f = sidebar()
  try {
    f.views.updateViewState(f.id, true, true)
    const posted = f.webview.postMessage("never delivered")
    await vi.advanceTimersByTimeAsync(1)
    expect(f.views.deliverMessage(f.id, { __kaminClosing: true, document: "an older page" }, f.page.owner)).toBe(false)
    expect(f.views.deliverMessage(f.id, { __kaminClosing: true, document: f.page.document }, f.page.owner)).toBe(true)
    // Settled by the notice, not by the 10 s ACK deadline.
    await expect(posted).resolves.toBe(false)
    expect(f.view().visible).toBe(false)
    expect(f.messages).toEqual([])
  } finally { f.views.dispose(); vi.useRealTimers() }
})

it("a page that speaks after its closing notice is answered again (the shell reopened the same document)", async () => {
  // 1.0.172: the shell reloads a page with unchanged HTML; the old page's
  // closing notice named the same document, the view stayed hidden and every
  // reply to the reloaded page was refused, so it never left its loader.
  vi.useFakeTimers()
  const f = sidebar()
  try {
    f.views.updateViewState(f.id, true, true)
    let changes = 0
    ;(f.view() as unknown as { onDidChangeVisibility: (fn: () => void) => unknown }).onDidChangeVisibility(() => { changes++ })
    expect(f.views.deliverMessage(f.id, { __kaminClosing: true, document: f.page.document }, f.page.owner)).toBe(true)
    expect(f.view().visible).toBe(false)
    // The reloaded page of the same document asks for its start.
    expect(f.views.deliverMessage(f.id, { kind: "invoke", channel: "view:start", id: 1 }, f.page.owner)).toBe(true)
    expect(f.messages).toEqual([{ kind: "invoke", channel: "view:start", id: 1 }])
    expect(f.view().visible).toBe(true)
    expect(changes).toBe(2)
    const reply = f.webview.postMessage("the reply")
    await vi.advanceTimersByTimeAsync(1)
    expect(f.views.deliverMessage(f.id, { __kaminAck: true, owner: f.page.owner, document: f.page.document, sequence: 1, accepted: true }, f.page.owner)).toBe(true)
    await expect(reply).resolves.toBe(true)
  } finally { f.views.dispose(); vi.useRealTimers() }
})

it("a page the shell hid while it was closed stays hidden when it speaks", () => {
  const f = sidebar()
  try {
    f.views.updateViewState(f.id, true, true)
    f.views.deliverMessage(f.id, { __kaminClosing: true, document: f.page.document }, f.page.owner)
    f.views.updateViewState(f.id, false, false)
    f.views.deliverMessage(f.id, { kind: "send", channel: "late" }, f.page.owner)
    expect(f.view().visible).toBe(false)
  } finally { f.views.dispose() }
})

it("a page the shell shows again after its closing notice is answered when it speaks", async () => {
  // 1.0.174 smoke: on a cold start the shell closed a view's first browser and
  // reported the view state before the reopened page of the same document spoke.
  // The state report dropped the closing notice, so the page never revived and
  // all its view:start replies were refused.
  vi.useFakeTimers()
  const f = sidebar()
  try {
    f.views.updateViewState(f.id, true, true)
    expect(f.views.deliverMessage(f.id, { __kaminClosing: true, document: f.page.document }, f.page.owner)).toBe(true)
    f.views.updateViewState(f.id, true, true)
    expect(f.views.deliverMessage(f.id, { kind: "invoke", channel: "view:start", id: 1 }, f.page.owner)).toBe(true)
    expect(f.view().visible).toBe(true)
    const reply = f.webview.postMessage("the reply")
    await vi.advanceTimersByTimeAsync(1)
    expect(f.views.deliverMessage(f.id, { __kaminAck: true, owner: f.page.owner, document: f.page.document, sequence: 1, accepted: true }, f.page.owner)).toBe(true)
    await expect(reply).resolves.toBe(true)
  } finally { f.views.dispose(); vi.useRealTimers() }
})
it("a page closed twice before it speaks is shown again when it speaks", async () => {
  // 1.0.174 cold starts restoring 5 chats: the Tools view's browser was made
  // three times, so its document got two closing notices before the page
  // spoke. The second recorded the hidden state the first had set; the revived
  // view stayed hidden and every reply to the page was refused.
  vi.useFakeTimers()
  const f = sidebar()
  try {
    f.views.updateViewState(f.id, true, true)
    expect(f.views.deliverMessage(f.id, { __kaminClosing: true, document: f.page.document }, f.page.owner)).toBe(true)
    expect(f.views.deliverMessage(f.id, { __kaminClosing: true, document: f.page.document }, f.page.owner)).toBe(true)
    expect(f.views.deliverMessage(f.id, { kind: "invoke", channel: "view:start", id: 1 }, f.page.owner)).toBe(true)
    expect(f.view().visible).toBe(true)
    const reply = f.webview.postMessage("the reply")
    await vi.advanceTimersByTimeAsync(1)
    expect(f.views.deliverMessage(f.id, { __kaminAck: true, owner: f.page.owner, document: f.page.document, sequence: 1, accepted: true }, f.page.owner)).toBe(true)
    await expect(reply).resolves.toBe(true)
  } finally { f.views.dispose(); vi.useRealTimers() }
})
it("a hidden view's refused posts are said in the host log, with its visibility changes", async () => {
  const lines: string[] = []
  const write = vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => { lines.push(String(chunk)); return true })
  const f = sidebar()
  try {
    f.views.updateViewState(f.id, false, false)
    for (let n = 0; n < 10; n++) await expect(f.webview.postMessage(n)).resolves.toBe(false)
    const said = (prefix: string) => lines.filter(line => line.startsWith(prefix)).map(line => JSON.parse(line.slice(prefix.length)) as Record<string, unknown>)
    expect(said("[webview] view visibility ")).toEqual([{ view: f.id, document: f.page.document, visible: false }])
    expect(said("[webview] post refused ")).toEqual([
      { view: f.id, owner: f.page.owner, document: f.page.document, reason: "view hidden" },
      { view: f.id, owner: f.page.owner, document: f.page.document, reason: "view hidden", refused: 10 },
    ])
  } finally { write.mockRestore(); f.views.dispose() }
})
it("a frame replayed after a restart reaches only an extension that declares kaminWebviewReplay", () => {
  const replayed = { kind: "send", channel: "submit", args: ["typed before the restart"], __kaminReplayed: true }
  const plain = sidebar()
  try {
    expect(plain.views.deliverMessage(plain.id, replayed, plain.page.owner)).toBe(true)
    expect(plain.messages).toEqual([])
  } finally { plain.views.dispose() }
  const declared = sidebar()
  try {
    declared.views.setReplay("audit.owner", true)
    expect(declared.views.deliverMessage(declared.id, replayed, declared.page.owner)).toBe(true)
    expect(declared.messages).toEqual([replayed])
  } finally { declared.views.dispose() }
})

it("a frame of a page that is gone reaches its extension without showing the page as loaded", () => {
  const f = sidebar()
  try {
    f.views.updateViewState(f.id, true, true)
    f.views.deliverMessage(f.id, { __kaminClosing: true, document: f.page.document }, f.page.owner)
    const left = (msg: unknown) => ({ __kaminLeft: true, msg })
    expect(f.views.deliverMessages(f.id, [left("a string"), left({ kind: "send", n: 2 })], f.page.owner)).toEqual([true, true])
    expect(f.messages).toEqual(["a string", { kind: "send", n: 2 }])
    expect(f.view().visible).toBe(false)
    expect(f.views.deliverMessage(f.id, { kind: "send", n: 3 }, f.page.owner)).toBe(true)
    expect(f.view().visible).toBe(true)
  } finally { f.views.dispose() }
})
