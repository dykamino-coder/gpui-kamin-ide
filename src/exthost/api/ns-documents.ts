// `vscode.workspace` document surface (B5): textDocuments, openTextDocument,
// and the onDid{Open,Close,Change,Save}TextDocument events. Split from
// ns-workspace.ts to hold the 250-LOC ceiling. Backed by the host document
// mirror (DocumentHost) which the renderer's Monaco doc-sync feeds.
import { URI } from "vscode-uri"
import type { HostDocument } from "../host-services.js"
import { Range } from "./classes-core.js"
import type { NsHooks } from "./ns-builders.js"
import { mirroredPath, saveOwned } from "./owner-requests.js"
import { EventEmitter } from "./shared.js"
import { TextDocument } from "./text-document.js"
import { pathOf } from "./workspace-resources.js"

/** vscode.TextDocumentContentChangeEvent (B5b) — real incremental changes. */
interface ContentChange {
  range: Range
  rangeOffset: number
  rangeLength: number
  text: string
}
interface TextDocumentChangeEvent {
  document: TextDocument
  contentChanges: readonly ContentChange[]
  reason: undefined
}

export function buildDocuments(h: NsHooks) {
  const docHost = h.workspaceHost.documents
  const fsHost = h.workspaceHost.fs
  let untitledSeq = 0
  // A handle lives until the URI closes. Each operation reads the latest
  // owner and revision. A handle from a previous lifetime stays retired.
  const cache = new Map<string, TextDocument>()
  const docFor = (uri: string): TextDocument => {
    const prior = cache.get(uri)
    if (prior) return prior
    const read = (): HostDocument | undefined => cache.get(uri) === doc ? docHost.get(uri) : undefined
    const doc = new TextDocument(URI.file(uri), read, () => saveOwned(docHost, read()))
    cache.set(uri, doc)
    return doc
  }

  const onOpen = new EventEmitter<TextDocument>()
  const onClose = new EventEmitter<TextDocument>()
  const onSave = new EventEmitter<TextDocument>()
  const onChange = new EventEmitter<TextDocumentChangeEvent>()
  docHost.onDidOpen((d) => { onOpen.fire(docFor(d.uri)) })
  docHost.onDidSave((d) => { onSave.fire(docFor(d.uri)) })
  docHost.onDidChange((d, changes) => {
    onChange.fire({
      document: docFor(d.uri),
      contentChanges: changes.map((c) => ({
        range: new Range(c.range.startLine, c.range.startChar, c.range.endLine, c.range.endChar),
        rangeOffset: c.rangeOffset,
        rangeLength: c.rangeLength,
        text: c.text,
      })),
      reason: undefined,
    })
  })
  docHost.onDidClose((d) => { const doc = docFor(d.uri); doc.leave(d); cache.delete(d.uri); onClose.fire(doc) })

  // `_options` (e.g. { encoding }) is accepted for d.ts arity; encoding
  // negotiation isn't wired yet (always UTF-8).
  const openTextDocument = async (arg?: unknown, _options?: { encoding?: string }): Promise<TextDocument> => {
    const uri = arg instanceof URI ? arg : typeof arg === "string" ? URI.file(arg) : undefined
    if (uri) {
      // `untitled:` URIs are blank scratch buffers — never hit disk.
      if (uri.scheme === "untitled") {
        const snap: HostDocument = { uri: uri.toString(), languageId: "plaintext", version: 1, content: "" }
        return new TextDocument(uri, () => snap)
      }
      const path = mirroredPath(docHost, pathOf(uri))
      if (docHost.get(path)) return docFor(path)
      // Not open in an editor — load from disk and register it in the mirror
      // so it appears in textDocuments and gets change/close events.
      try {
        const content = new TextDecoder().decode(await fsHost.readFile(path))
        docHost.open({ uri: path, languageId: "plaintext", version: 1, content })
        return docFor(path)
      } catch {
        return new TextDocument(uri, () => undefined)
      }
    }
    const opts = (arg ?? {}) as { content?: string; language?: string }
    // Unique untitled name per call so two openTextDocument({content}) calls
    // don't collide on one identity (which would drop the second's content).
    const name = `Untitled-${String(++untitledSeq)}`
    const docUri = URI.from({ scheme: "untitled", path: name })
    const snap: HostDocument = {
      uri: docUri.toString(), languageId: opts.language ?? "plaintext", version: 1, content: opts.content ?? "",
    }
    return new TextDocument(docUri, () => snap)
  }

  return {
    /** Shared TextDocument-by-uri lookup so `window.activeTextEditor.document`
     *  has the same identity as `workspace.textDocuments` (B5b-2a). */
    docFor,
    list: (): TextDocument[] => docHost.list().map((d) => docFor(d.uri)),
    openTextDocument,
    onDidOpen: onOpen.event,
    onDidClose: onClose.event,
    onDidChange: onChange.event,
    onDidSave: onSave.event,
  }
}

export type DocumentsApi = ReturnType<typeof buildDocuments>
