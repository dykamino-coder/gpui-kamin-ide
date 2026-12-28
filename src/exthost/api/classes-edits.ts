// What an extension asks to have changed: edits of text, snippets and files,
// gathered into one WorkspaceEdit.
import { type PositionLike, Range } from "./classes-geometry.js"

/** One stored text edit inside a WorkspaceEdit (range + replacement text). */
interface StoredTextEdit { range: unknown; newText: string; metadata?: unknown }
interface StoredSnippetEdit { range: unknown; snippet: SnippetLike; keepWhitespace?: boolean | undefined; metadata?: unknown }
export type StoredEdit = StoredTextEdit | StoredSnippetEdit
interface SnippetLike { value: string }

export function isSnippetEdit(edit: unknown): edit is StoredSnippetEdit {
  return typeof (edit as { snippet?: { value?: unknown } } | null)?.snippet?.value === "string"
}
/** Options vscode's createFile/deleteFile/renameFile accept (union of the
 *  three shapes; each op reads only its own fields). */
export interface WorkspaceFileOpOptions {
  overwrite?: boolean
  ignoreIfExists?: boolean
  ignoreIfNotExists?: boolean
  recursive?: boolean
  // DataTransferFile.data() в d.ts обязателен — `?` не нужен.
  contents?: Uint8Array | { data: () => Promise<Uint8Array> }
}
/** A file operation a WorkspaceEdit can carry alongside text edits. */
export interface WorkspaceFileOp { type: "create" | "delete" | "rename"; uri?: unknown; from?: unknown; to?: unknown; options?: WorkspaceFileOpOptions | undefined; metadata?: unknown }

function textOnly(edits: readonly StoredEdit[]): StoredTextEdit[] {
  return edits.filter((edit): edit is StoredTextEdit => !("snippet" in edit))
}

/** Real WorkspaceEdit (B6l) — stores per-resource text edits + file ops so
 *  rename / code-action providers actually carry their changes to the host.
 *  Previously a no-op stub, which silently dropped every edit. */
export class WorkspaceEdit {
  private readonly textEdits = new Map<string, { uri: unknown; edits: StoredEdit[] }>()
  readonly fileOps: WorkspaceFileOp[] = []

  private keyOf(uri: unknown): string { return String((uri as { toString?: () => string })?.toString?.() ?? uri) }
  private bucket(uri: unknown): { uri: unknown; edits: StoredEdit[] } {
    const k = this.keyOf(uri)
    let b = this.textEdits.get(k)
    if (!b) { b = { uri, edits: [] }; this.textEdits.set(k, b) }
    return b
  }
  get size(): number { return this.textEdits.size + this.fileOps.length }
  replace(uri: unknown, range: unknown, newText: string, metadata?: unknown): void {
    this.bucket(uri).edits.push({ range, newText, ...(metadata ? { metadata } : {}) })
  }
  insert(uri: unknown, position: PositionLike, newText: string, metadata?: unknown): void {
    this.replace(uri, Range.at(position), newText, metadata)
  }
  delete(uri: unknown, range: unknown, metadata?: unknown): void { this.replace(uri, range, "", metadata) }
  has(uri: unknown): boolean { return this.get(uri).length > 0 }
  /** Without edits, those of the file are taken back. */
  set(uri: unknown, edits: readonly (StoredEdit | [StoredEdit, unknown])[] | null | undefined): void {
    if (!edits?.length) this.textEdits.delete(this.keyOf(uri))
    else this.bucket(uri).edits = edits.map(e => Array.isArray(e) ? { ...e[0], metadata: e[1] } : e)
  }
  get(uri: unknown): StoredTextEdit[] { return textOnly(this.textEdits.get(this.keyOf(uri))?.edits ?? []) }
  /** Text edits only, as in VS Code: snippets have no place in this list. */
  entries(): [unknown, StoredTextEdit[]][] {
    return this.documentEdits().map(([uri, edits]): [unknown, StoredTextEdit[]] => [uri, textOnly(edits)]).filter(([, edits]) => edits.length)
  }
  /** @internal Everything to be done to the files, for those who apply it. */
  documentEdits(): [unknown, StoredEdit[]][] { return Array.from(this.textEdits.values(), (b) => [b.uri, b.edits]) }
  createFile(uri: unknown, options?: WorkspaceFileOpOptions, metadata?: unknown): void { this.fileOps.push({ type: "create", uri, options, metadata }) }
  deleteFile(uri: unknown, options?: WorkspaceFileOpOptions, metadata?: unknown): void { this.fileOps.push({ type: "delete", uri, options, metadata }) }
  renameFile(from: unknown, to: unknown, options?: WorkspaceFileOpOptions, metadata?: unknown): void { this.fileOps.push({ type: "rename", from, to, options, metadata }) }
}

class TextEditCtor { constructor(public range: unknown, public newText: string) {} }
export const TextEdit = Object.assign(TextEditCtor, {
  replace: (range: unknown, newText: string) => new TextEditCtor(range, newText),
  insert: (position: PositionLike, newText: string) => new TextEditCtor(Range.at(position), newText),
  delete: (range: unknown) => new TextEditCtor(range, ""),
  setEndOfLine: (eol: number) => ({ newEol: eol }),
})
export type TextEdit = TextEditCtor

/** A text edit whose text is a snippet: its first stop is selected afterwards. */
export class SnippetTextEdit {
  /** The lines of the snippet are not moved to the indent of the line it is put on. */
  keepWhitespace?: boolean
  constructor(public range: unknown, public snippet: SnippetLike) {}
  static replace(range: unknown, snippet: SnippetLike): SnippetTextEdit { return new SnippetTextEdit(range, snippet) }
  static insert(position: PositionLike, snippet: SnippetLike): SnippetTextEdit { return new SnippetTextEdit(Range.at(position), snippet) }
}
