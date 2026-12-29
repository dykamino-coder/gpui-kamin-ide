import { expect, it, vi } from "vitest"
import type { NsHooks } from "./ns-builders.js"
import { buildWindow } from "./ns-builders.js"

it("a page of a declared view has the scope the manifest gives that view", () => {
  const views = {
    side: [{ id: "chat.form.own", kaminScope: "window" }, { id: "chat.form" }, { id: "chat", kaminScope: "window" }],
    other: [{ id: "tree" }],
  }
  const registerWebviewViewProvider = vi.fn<(...args: unknown[]) => { dispose: () => void }>(() => ({ dispose: () => undefined }))
  const hooks = { listExtensions: () => [{ id: "a.b", extensionPath: "/ext", packageJSON: { contributes: { views } } }],
    webviews: { registerWebviewViewProvider, setReplay: () => undefined } } as unknown as NsHooks
  const { registerWebviewViewProvider: register } = buildWindow(hooks, "a.b", {} as never)
  for (const id of ["chat", "chat.one", "chat.x.y", "chat.form", "chat.form.z", "chat.form.own.z", "tree.one", "chatter"]) register(id, { resolveWebviewView: () => undefined })
  expect(registerWebviewViewProvider.mock.calls.map(call => [call[0], call[4]])).toEqual([
    ["chat", "window"], ["chat.one", "window"], ["chat.x.y", "window"], ["chat.form", undefined], ["chat.form.z", undefined],
    ["chat.form.own.z", "window"], ["tree.one", undefined], ["chatter", undefined],
  ])
})