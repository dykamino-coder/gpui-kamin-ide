import { resolve } from "node:path"
import { afterEach, expect, it, vi } from "vitest"
import { URI } from "vscode-uri"
import type { DocumentHost } from "../host-services.js"
import { Position, Range, SnippetTextEdit, TextEdit, WorkspaceEdit } from "./classes-core.js"
import { SnippetString } from "./classes-lang.js"
import { toWorkspaceEditDto } from "./language-feature-dtos-nav.js"
import type { NsHooks } from "./ns-builders.js"
import type { DocumentsApi } from "./ns-documents.js"
import { buildWorkspace } from "./ns-workspace.js"

const file = URI.file(resolve("fake.ts"))
const line = new Range(1, 2, 1, 5)
const loop = new SnippetString("for (${1:x}) {\n\t$0\n}")

function editor(content = "one\n  two\nthree") {
  const asked = vi.fn((_method: string, _payload: unknown) => Promise.resolve(true))
  const get = (uri: string) => ({ uri, owner: "editor", complete: true, dirty: false, version: 2, languageId: "ts", content })
  const idle = () => undefined
  const hooks = { workspaceHost: { fs: {}, getFolderPath: () => null, onDidChangeFolder: idle, config: { onDidChange: idle },
    documents: { get, requestEditor: asked } as unknown as DocumentHost } } as unknown as NsHooks
  return { asked, applyEdit: buildWorkspace(hooks, { list: () => [] } as unknown as DocumentsApi).applyEdit }
}
afterEach(() => { vi.restoreAllMocks() })

it("a snippet edit keeps its range and snippet, and a position is an empty range", () => {
  const edit = SnippetTextEdit.insert(new Position(3, 4), loop)
  expect(edit).toBeInstanceOf(SnippetTextEdit)
  expect([edit.range, edit.snippet]).toEqual([new Range(3, 4, 3, 4), loop])
  expect(SnippetTextEdit.replace(line, loop)).toMatchObject({ range: line, snippet: loop })
})

it("snippets are no text edits of a WorkspaceEdit, and no edits take a file back", () => {
  const edit = new WorkspaceEdit()
  edit.set(file, [new SnippetTextEdit(line, loop)])
  expect([edit.has(file), edit.get(file), edit.entries(), edit.size]).toEqual([false, [], [], 1])
  edit.set(file, [new SnippetTextEdit(line, loop), new TextEdit(line, "x")])
  expect(edit.get(file)).toEqual([new TextEdit(line, "x")])
  edit.set(file, undefined)
  expect([edit.has(file), edit.size]).toEqual([false, 0])
})

it("puts the text of a snippet into the file and selects its first stop", async () => {
  const { asked, applyEdit } = editor()
  const edit = new WorkspaceEdit()
  edit.set(file, [new TextEdit(new Range(0, 0, 0, 0), "use a\n"), new SnippetTextEdit(line, loop)])
  expect(await applyEdit(edit)).toBe(true)
  expect(asked.mock.calls).toMatchObject([
    ["kamin:editor:applyVersionedEdits", { version: 2, edits: [
      { text: "use a\n" }, { range: { startLine: 1, startChar: 2, endLine: 1, endChar: 5 }, text: "for (x) {\n  \t\n  }" },
    ] }],
    ["kamin:editor:view", { do: "select", selection: { anchor: { line: 2, character: 7 }, active: { line: 2, character: 8 } } }],
  ])
})

it("names what it cannot insert and changes nothing", async () => {
  const warn = vi.spyOn(console, "warn").mockReturnValue()
  const { asked, applyEdit } = editor()
  const edit = new WorkspaceEdit()
  edit.set(file, [new TextEdit(line, "x"), new SnippetTextEdit(line, new SnippetString("$CLIPBOARD"))])
  expect(await applyEdit(edit)).toBe(false)
  expect(asked).not.toHaveBeenCalled()
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("CLIPBOARD"))
  expect(toWorkspaceEditDto(edit)).toBeNull()
})

it("asks before a snippet that needs a confirmation", async () => {
  const { asked, applyEdit } = editor()
  const edit = new WorkspaceEdit()
  edit.set(file, [[new SnippetTextEdit(line, loop), { needsConfirmation: true, label: "ask" }]])
  expect(await applyEdit(edit)).toBe(false)
  expect(asked).not.toHaveBeenCalled()
})

it("gives a quick fix or a rename the text of the snippet", () => {
  const edit = new WorkspaceEdit()
  edit.set(file, [new SnippetTextEdit(line, loop)])
  expect(toWorkspaceEditDto(edit)?.edits).toMatchObject([{ textEdit: { newText: "for (x) {\n\t\n}" } }])
})