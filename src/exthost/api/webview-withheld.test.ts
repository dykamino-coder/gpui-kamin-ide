// A hidden view's last picture is outdated once something was withheld from it.
import { expect, it, vi } from "vitest"
import { fixture } from "./webview-shim-fixture.js"
import { Webviews } from "./webview.js"

interface View { webview: { html: string; postMessage: (msg: unknown) => Promise<boolean>; noteWithheld: () => void } }

function shown() {
  const told: unknown[] = []
  const host = new Webviews((channel, payload) => { if (channel === "kamin:webview:outdated") told.push(payload) })
  let view: View | undefined
  host.registerWebviewViewProvider("kit.view", { resolveWebviewView: v => { view = v as View; view.webview.html = "<p></p>" } }, "/kit", "kit.ext")
  host.resolveView("kit.view")
  if (!view) throw new Error("the view was not resolved")
  const show = (visible: boolean): void => { host.updateViewState("kit.view", visible, visible) }
  return { host, view, told, show }
}

it("tells the shell once per hiding, for a refused post and for one the extension kept", async () => {
  vi.spyOn(process.stderr, "write").mockReturnValue(true)
  const { host, view, told, show } = shown()
  view.webview.noteWithheld()
  expect(told).toEqual([]) // on screen: it draws what it is sent
  show(false)
  expect(told).toEqual([])
  view.webview.noteWithheld()
  view.webview.noteWithheld()
  await expect(view.webview.postMessage("late")).resolves.toBe(false)
  expect(told).toEqual([expect.objectContaining({ id: "kit.view" })])
  show(true)
  show(false)
  await expect(view.webview.postMessage("again")).resolves.toBe(false)
  expect(told).toHaveLength(2)
  host.dispose()
  vi.restoreAllMocks()
})

it("the page answers a show with its number after two of its own frames", () => {
  const frames: (() => void)[] = []
  const f = fixture(false, undefined, callback => { frames.push(callback) })
  ;(f.window.__kaminShown as (number: number) => void)(7)
  expect(f.requests).toHaveLength(0)
  frames.shift()?.()
  expect(f.requests).toHaveLength(0)
  frames.shift()?.()
  expect(f.requests.map(r => [r.url, JSON.parse(r.body) as unknown])).toEqual([["/__ipc", { __kaminShown: 7, __view: "test", document: 1 }]])
})
