// Drive the child dispatch table and the workspace events used by language clients.
import { join } from "node:path"
import { afterEach, expect, it, vi } from "vitest"
import { buildInvokeTable } from "../kamin-host/exthost-bridge/child-invoke.js"
import { buildWorkspaceHost, type ChildDeps } from "../kamin-host/exthost-bridge/child-proxies.js"
import { getDoc, listDocs, syncDocClose } from "../kamin-host/services/documents.js"
import { testDirectories } from "../kamin-host/test-directories.js"
import { Range } from "./api/classes-core.js"
import type { NsHooks } from "./api/ns-builders.js"
import { buildLanguages } from "./api/ns-data.js"
import { buildDocuments } from "./api/ns-documents.js"
import { buildWorkspace } from "./api/ns-workspace.js"
import type { ExtHost } from "./index.js"

const tmp = testDirectories()
const table = buildInvokeTable({} as ExtHost, value => value)
afterEach(() => {
  for (const { uri } of listDocs()) {
    syncDocClose(uri, "a")
    syncDocClose(uri, "b")
  }
})

function setup() {
  const uri = join(tmp(), "sample.ts")
  const requestRenderer = vi.fn().mockResolvedValue(true)
  const workspaceHost = buildWorkspaceHost({ requestRenderer } as unknown as ChildDeps)
  const hooks = { workspaceHost, diagnostics: {} } as unknown as NsHooks
  const docs = buildDocuments(hooks)
  const workspace = buildWorkspace(hooks, docs)
  const languages = buildLanguages(hooks, docs)
  const selector = [{ scheme: "file", language: "typescript" }]
  const events: string[] = []
  const changes = vi.fn()
  workspace.onDidOpenTextDocument(doc => {
    if (languages.match(selector, doc)) events.push("didOpen")
    else events.push("other language")
  })
  workspace.onDidChangeTextDocument(event => {
    if (languages.match(selector, event.document)) events.push("didChange")
    changes(event.contentChanges)
  })
  workspace.onDidSaveTextDocument(() => { events.push("didSave") })
  workspace.onDidCloseTextDocument(() => { events.push("didClose") })
  const send = (text: string, version: number, owner = "a", dirty = true, languageId = "typescript", complete = true) =>
    table["doc:open"]?.({ uri, content: text, languageId, version, dirty, complete }, owner)
  return { uri, send, events, changes, workspace, requestRenderer }
}

it("publishes one UTF-16 replacement for an entire editor batch and stays silent on clean refresh", () => {
  const { send, uri, events, changes } = setup()
  send("a\r\n😃abc\r\nxy!", 0)
  send("a\r\n😃Abc\r\nxY!", 2)
  table["doc:save"]?.(uri, "a", 2)
  send("a\r\n😃Abc\r\nxY!", 2, "a", false)
  send("a\r\n😃Abc\r\nxY!", 2, "a", false, "typescript", false)
  expect(events).toEqual(["didOpen", "didChange", "didSave"])
  expect(changes).toHaveBeenCalledExactlyOnceWith([{
    range: new Range(1, 2, 2, 2), rangeOffset: 5, rangeLength: 7, text: "Abc\r\nxY",
  }])
  expect(getDoc(uri)?.complete).toBe(false)
})

it("keeps public versions increasing across owners but saves the owning editor revision", async () => {
  const { send, uri, events, workspace, requestRenderer } = setup()
  send("one", 9)
  const first = workspace.textDocuments[0]
  const changed = vi.fn()
  workspace.onDidChangeTextDocument(event => { changed(event.document) })
  send("two", 0, "b")
  table["doc:close"]?.(uri, "a")
  expect(events).toEqual(["didOpen", "didChange"])
  const current = workspace.textDocuments[0]
  expect(current?.version).toBe(10)
  expect(current).toBe(first)
  expect(changed.mock.calls[0]?.[0]).toBe(first)
  expect(first?.getText()).toBe("two")
  expect(await first?.save()).toBe(true)
  expect(requestRenderer).toHaveBeenCalledWith("kamin:editor:save", { uri, owner: "b", version: 0, complete: true })
  table["doc:save"]?.(uri, "b", 10)
  table["doc:save"]?.(uri, "b", 0)
  send("two", 0, "b", false)
  send("two!", 1, "b")
  expect(current?.version).toBe(11)
  expect(events).toEqual(["didOpen", "didChange", "didSave", "didChange"])
})

it("only relanguages with close/open and never reopens on metadata-only handoff", () => {
  const { send, events, uri } = setup()
  send("a", 1)
  send("a", 0, "b")
  send("a", 1, "b", false, "plaintext")
  table["doc:close"]?.(uri, "a")
  table["doc:close"]?.(uri, "b")
  expect(events).toEqual(["didOpen", "didClose", "other language", "didClose"])
})

it("maps consecutive edits against the old lines even after moving the caret back", () => {
  const { send, events, changes } = setup()
  send("a\nb", 0)
  send("a\nbc", 1)
  send("a\nbc\nx", 2)
  send("a\nbc\nxy", 3)
  send("A\nbc\nxy", 4)
  expect(events).toEqual(["didOpen", "didChange", "didChange", "didChange", "didChange"])
  expect(changes.mock.calls.map(([batch]) => (batch as { range: Range }[])[0]?.range)).toEqual([
    new Range(1, 1, 1, 1), new Range(1, 2, 1, 2), new Range(2, 1, 2, 1), new Range(0, 0, 0, 1),
  ])
})

it("reports a distant first edit after repeated full blocks and a partial block", () => {
  const { send, changes } = setup()
  const prefix = `${"x\n".repeat(999_990)}z`
  send(prefix, 0)
  send(`${prefix}!`, 1)
  expect(changes).toHaveBeenCalledExactlyOnceWith([{
    range: new Range(999_990, 1, 999_990, 1), rangeOffset: prefix.length, rangeLength: 0, text: "!",
  }])
})

it.each([
  ["a😃b", "a😄b", 1, 2, "😄"],
  ["x\r\nz", "x\nz", 1, 2, "\n"],
  ["xy", "zxy", 0, 0, "z"],
  ["xy", "x", 1, 1, ""],
] as const)("preserves character and newline boundaries in %j", (before, after, rangeOffset, rangeLength, text) => {
  const { send, changes } = setup()
  send(before, 0)
  send(after, 1)
  expect(changes).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ rangeOffset, rangeLength, text })])
})
