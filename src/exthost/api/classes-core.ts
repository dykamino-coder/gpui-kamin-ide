import { type PositionLike, Range } from "./classes-geometry.js"
import { Disposable, EventEmitter, type EventSignature } from "./shared.js"
export * from "./classes-geometry.js"
// Core data classes — geometry (classes-geometry.ts), theming (Theme*), trees,
// transfers, edits, errors. These appear in nearly every extension's
// require-time evaluation.

export class LocationLink {}
export class MarkdownString {
  isTrusted = false
  constructor(public value = "", public supportThemeIcons = false) {}
  appendText(v: string): this { this.value += v; return this }
  appendMarkdown(v: string): this { this.value += v; return this }
  appendCodeblock(v: string): this { this.value += v; return this }
}
export class ThemeColor { constructor(public id: string) {} }
export class ThemeIcon {
  static readonly File = { id: "file" }
  static readonly Folder = { id: "folder" }
  constructor(public id: string, public color?: ThemeColor) {}
}
export class TreeItem { constructor(public label: unknown, public collapsibleState?: number) {} }
export class DataTransferItem {
  constructor(public value: unknown) {}
  asString(): Promise<string> { return Promise.resolve(String(this.value)) }
  asFile(): undefined { return undefined }
}
export class DataTransfer {
  // Real backing store: tree DnD runs handleDrag + handleDrop both in the host,
  // so items set during a drag are read back on drop without crossing the WS.
  // Mime types are case-insensitive (VS Code parity).
  private readonly items = new Map<string, DataTransferItem>()
  get(mime: string): DataTransferItem | undefined { return this.items.get(mime.toLowerCase()) }
  set(mime: string, item: DataTransferItem): void { this.items.set(mime.toLowerCase(), item) }
  forEach(cb: (item: DataTransferItem, mime: string, dt: DataTransfer) => void): void {
    for (const [mime, item] of this.items) cb(item, mime, this)
  }
  *[Symbol.iterator](): IterableIterator<[string, DataTransferItem]> { yield* this.items }
}
/** One stored text edit inside a WorkspaceEdit (range + replacement text). */
interface StoredTextEdit { range: unknown; newText: string; metadata?: unknown }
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

/** Real WorkspaceEdit (B6l) — stores per-resource text edits + file ops so
 *  rename / code-action providers actually carry their changes to the host.
 *  Previously a no-op stub, which silently dropped every edit. */
export class WorkspaceEdit {
  private readonly textEdits = new Map<string, { uri: unknown; edits: StoredTextEdit[] }>()
  readonly fileOps: WorkspaceFileOp[] = []

  private keyOf(uri: unknown): string { return String((uri as { toString?: () => string })?.toString?.() ?? uri) }
  private bucket(uri: unknown): { uri: unknown; edits: StoredTextEdit[] } {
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
  has(uri: unknown): boolean { return this.textEdits.has(this.keyOf(uri)) }
  set(uri: unknown, edits: (StoredTextEdit | [StoredTextEdit, unknown])[]): void {
    this.bucket(uri).edits = (edits ?? []).map(e => Array.isArray(e) ? { ...e[0], metadata: e[1] } : e)
  }
  get(uri: unknown): StoredTextEdit[] { return this.textEdits.get(this.keyOf(uri))?.edits ?? [] }
  entries(): [unknown, StoredTextEdit[]][] { return [...this.textEdits.values()].map((b) => [b.uri, b.edits]) }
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

class SnippetTextEditCtor {}
export const SnippetTextEdit = Object.assign(SnippetTextEditCtor, {
  replace: () => ({}), insert: () => ({}),
})

export class RelativePattern { constructor(public base: unknown, public pattern: string) {} }

export class CancellationTokenSource {
  private readonly listeners = new EventEmitter<void>()
  private disposed = false
  private readonly subscribe: EventSignature<void> = (listener, thisArgs, disposables) => {
    if (this.token.isCancellationRequested) {
      const timer = setTimeout(() => { listener.call(thisArgs) }, 0)
      const sub = new Disposable(() => { clearTimeout(timer) })
      disposables?.push(sub)
      return sub
    }
    if (this.disposed) return new Disposable(() => {})
    return this.listeners.event(listener, thisArgs, disposables)
  }
  readonly token = { isCancellationRequested: false, onCancellationRequested: this.subscribe }
  cancel(): void {
    if (this.disposed || this.token.isCancellationRequested) return
    this.token.isCancellationRequested = true
    this.listeners.fire()
    this.listeners.dispose()
  }
  dispose(): void {
    this.disposed = true
    this.listeners.dispose()
  }
}
export class CancellationError extends Error { constructor() { super("Canceled"); this.name = "Canceled" } }

class FileSystemErrorCtor extends Error { code = "Unknown" }
const errorOf = (code: string) => (msg?: string) => Object.assign(new Error(msg), { code })
export const FileSystemError = Object.assign(FileSystemErrorCtor, {
  FileNotFound: errorOf("FileNotFound"),
  FileExists: errorOf("FileExists"),
  FileNotADirectory: errorOf("FileNotADirectory"),
  FileIsADirectory: errorOf("FileIsADirectory"),
  NoPermissions: errorOf("NoPermissions"),
  Unavailable: errorOf("Unavailable"),
})

export class FileDecoration {
  propagate = false
  constructor(public badge?: string, public tooltip?: string, public color?: ThemeColor) {}
}

export class QuickPickItem {}
export const QuickInputButtons = { Back: { iconPath: { id: "arrow-left" } } }
