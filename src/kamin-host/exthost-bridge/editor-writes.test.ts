// Requests of a TextEditor as the shell gets them.
import { dirname } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { DocumentHost } from "../../exthost/host-services.js"
import * as documents from "../services/documents.js"
import * as editors from "../services/editors.js"
import { editorWrites } from "./editor-writes.js"

const PATH = process.platform === "win32" ? "C:\\p\\a.ts" : "/p/a.ts"
const asked: [string, unknown][] = []
let answer = true
const docs = {
  get: documents.getDoc,
  requestEditor: (method: string, payload: unknown) => { asked.push([method, payload]); return Promise.resolve(answer) },
} as unknown as DocumentHost
const stat = vi.fn(() => Promise.resolve())
const writes = editorWrites(docs, stat, () => dirname(PATH))
const at = (line: number, character: number) => ({ line, character })
const range = { startLine: 1, startChar: 2, endLine: 1, endChar: 2 }

beforeEach(() => {
  documents.syncDocOpen({ uri: PATH, languageId: "ts", version: 3, content: "one\n  two", dirty: false, complete: true }, "tab")
})
afterEach(() => {
  documents.syncDocClose(PATH, "tab")
  editors.dropEditor(PATH)
  asked.length = 0
  answer = true
})

it("edits the revision the extension saw", async () => {
  expect(await writes.applyEdits(PATH, [{ range, text: "!" }])).toBe(true)
  expect(asked).toEqual([["kamin:editor:applyVersionedEdits", { uri: PATH, owner: "tab", version: 3, complete: true, edits: [{ range, text: "!" }] }]])
})

it("refuses an edit that changes line ends, and takes one that keeps them", async () => {
  const warn = vi.spyOn(console, "warn").mockReturnValue()
  expect(await writes.applyEdits(PATH, [], 2)).toBe(false)
  expect(warn).toHaveBeenCalledOnce()
  expect(await writes.applyEdits(PATH, [], 1)).toBe(true)
  warn.mockRestore()
})

it("a selection is readable at once and reported back only once", () => {
  const heard = vi.fn()
  const stop = editors.onEditorSelectionChange(heard)
  const selection = { anchor: at(0, 1), active: at(1, 2) }
  writes.setSelections(PATH, [selection])
  expect(editors.getEditorSelections(PATH)).toEqual([selection])
  editors.setEditorSelections(PATH, [{ ...selection }])
  expect(heard).toHaveBeenCalledOnce()
  expect(asked).toEqual([["kamin:editor:view", { do: "select", uri: PATH, selection }]])
  stop()
})

it("showing a file ends when it is in front", async () => {
  let shown = false
  const showing = writes.showDocument(PATH).then(() => { shown = true })
  await vi.waitFor(() => { expect(asked).toHaveLength(1) })
  expect([shown, asked]).toEqual([false, [["kamin:editor:view", { do: "show", uri: PATH }]]])
  editors.setActiveEditor(PATH)
  await showing
  stat.mockRejectedValueOnce(new Error("ENOENT"))
  await expect(writes.showDocument(PATH)).rejects.toThrow("ENOENT")
})

it("puts a snippet at the selection and selects its first stop", async () => {
  editors.setEditorSelections(PATH, [{ anchor: at(1, 5), active: at(1, 2) }])
  expect(await writes.insertSnippet(PATH, "if (${1:x}) {\n\t$0\n}")).toBe(true)
  expect(asked.map(([, payload]) => payload)).toMatchObject([
    { edits: [{ range: { startLine: 1, startChar: 2, endLine: 1, endChar: 5 }, text: "if (x) {\n  \t\n  }" }] },
    { do: "select", selection: { anchor: at(1, 6), active: at(1, 7) } },
  ])
})

it("does not insert a snippet it would have to leave text out of", async () => {
  const warn = vi.spyOn(console, "warn").mockReturnValue()
  expect(await writes.insertSnippet(PATH, "paste: $CLIPBOARD")).toBe(false)
  expect(asked).toEqual([])
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("CLIPBOARD"))
  warn.mockRestore()
})

it("tells a snippet the open folder", async () => {
  expect(await writes.insertSnippet(PATH, "$WORKSPACE_NAME/$RELATIVE_FILEPATH $LINE_COMMENT", range)).toBe(true)
  expect(asked[0]?.[1]).toMatchObject({ edits: [{ text: "p/a.ts //" }] })
})
