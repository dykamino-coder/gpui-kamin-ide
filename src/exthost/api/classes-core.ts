import { Disposable, EventEmitter, type EventSignature } from "./shared.js"
export * from "./classes-geometry.js"
export * from "./classes-edits.js"
// Core data classes — geometry (classes-geometry.ts), theming (Theme*), trees,
// transfers, edits (classes-edits.ts), errors. These appear in nearly every extension's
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
