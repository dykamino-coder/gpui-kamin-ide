// What an extension does to an open file through its TextEditor: edits, the
// selection, scrolling and colours. The text itself changes only as an edit of
// the exact revision the extension saw; the rest is a request to the view.
import { editOwned, mirroredPath, requestEditor } from "../../exthost/api/owner-requests.js"
import type { DocumentHost, EditorHost, HostSelection, HostTextEdit } from "../../exthost/host-services.js"
import * as editors from "../services/editors.js"
import { plainSnippet } from "./snippet-text.js"

const SHOW_TIMEOUT_MS = 10_000
const VIEW = "kamin:editor:view"
const CRLF = 2 // vscode.EndOfLine

type Writes = Pick<EditorHost, "applyEdits" | "revealRange" | "showDocument" | "setDecorations" | "disposeDecorationType" | "insertSnippet" | "setSelections">
type Point = HostSelection["active"]

/** The file as the shell names it: Windows drive letters are capital there. */
function shellPath(docs: DocumentHost, path: string): string {
  const open = mirroredPath(docs, path)
  return process.platform === "win32" && !docs.get(open) ? open.replace(/^[a-z]:/, (drive) => drive.toUpperCase()) : open
}

/** Resolves once `path` is the file in front. */
function inFront(path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = (error?: Error): void => {
      stop()
      clearTimeout(timer)
      if (error) reject(error)
      else resolve()
    }
    const stop = editors.onActiveEditorChange((uri) => { if (uri === path) done() })
    const timer = setTimeout(() => { done(new Error(`The editor did not show ${path}`)) }, SHOW_TIMEOUT_MS)
    if (editors.getActiveEditor() === path) done()
  })
}

/** Where a text that starts at `from` ends. */
function after(from: Point, text: string): Point {
  const lines = text.split("\n")
  const last = lines[lines.length - 1] ?? ""
  return lines.length === 1
    ? { line: from.line, character: from.character + last.length }
    : { line: from.line + lines.length - 1, character: last.length }
}

export function editorWrites(docs: DocumentHost, stat: (path: string) => Promise<unknown>): Writes {
  const view = (request: Record<string, unknown>) => requestEditor(docs, VIEW, request)
  const setSelections = (uri: string, selections: readonly HostSelection[]): void => {
    const [selection] = selections
    if (!selection) return
    // An extension reads back what it has just set.
    editors.setEditorSelections(uri, [selection])
    void view({ do: "select", uri, selection })
  }
  const applyEdits = async (uri: string, edits: readonly HostTextEdit[], eol?: number): Promise<boolean> => {
    const doc = docs.get(uri)
    if (eol !== undefined && doc && doc.content.includes("\n") && (eol === CRLF) !== doc.content.includes("\r\n")) {
      console.warn("Changing the line ends of an open file is not supported")
      return false
    }
    return await editOwned(docs, doc, edits)
  }
  return {
    applyEdits,
    setSelections,
    revealRange: async (uri, range, revealType) => { await view({ do: "reveal", uri, range, revealType }) },
    showDocument: async (uri) => {
      const path = shellPath(docs, uri)
      await stat(path)
      if (!await view({ do: "show", uri: path })) throw new Error(`The editor cannot show ${path}`)
      await inFront(path)
    },
    setDecorations: (uri, key, style, items) => {
      void view({ do: "decorate", uri, key, style, ranges: items.map((item) => item.range) })
    },
    disposeDecorationType: (key) => { void view({ do: "undecorate", key }) },
    insertSnippet: async (uri, snippet, location) => {
      const doc = docs.get(uri)
      if (!doc) return false
      const [selection] = editors.getEditorSelections(uri)
      const [a, b] = selection ? [selection.anchor, selection.active] : [{ line: 0, character: 0 }, { line: 0, character: 0 }]
      const backwards = a.line > b.line || (a.line === b.line && a.character > b.character)
      const [start, end] = backwards ? [b, a] : [a, b]
      const range = location ?? { startLine: start.line, startChar: start.character, endLine: end.line, endChar: end.character }
      const indent = /^[ \t]*/.exec(doc.content.split("\n", range.startLine + 1)[range.startLine] ?? "")?.[0] ?? ""
      const { text, stop } = plainSnippet(snippet, indent.slice(0, range.startChar))
      if (!await applyEdits(uri, [{ range, text }])) return false
      const from = { line: range.startLine, character: range.startChar }
      setSelections(uri, [{ anchor: after(from, text.slice(0, stop[0])), active: after(from, text.slice(0, stop[1])) }])
      return true
    },
  }
}
