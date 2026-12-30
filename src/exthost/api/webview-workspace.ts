// A restoration list belongs to its captured root, including during cancellation.
import { ViewOwnerKey } from "./webview-key.js"
import type { PersistedPanel, WebviewStore, WorkspaceRootsHost } from "./webview-types.js"

export class WebviewWorkspace {
  private root: string | null
  private suspended = false
  private unsubscribe: (() => void) | undefined
  // Views declared `"kaminScope": "window"`: their page belongs to the window,
  // not to the open folder — no project in their key, no folder in their roots,
  // and a folder switch keeps them (Rust `webview_owner` applies the same rule).
  private readonly windowViews = new Set<string>()

  constructor(private readonly host?: WorkspaceRootsHost, private readonly store?: WebviewStore) {
    this.root = host?.getFolderPath() ?? null
  }

  load(): PersistedPanel[] { return this.store?.available?.() === false ? [] : this.store?.load(this.root) ?? [] }

  project(): string | null { return this.root }
  active(): boolean { return !this.suspended }
  scope(viewId: string, window: boolean): void {
    if (window) this.windowViews.add(viewId)
    else this.windowViews.delete(viewId)
  }
  isWindow(viewId: string): boolean { return this.windowViews.has(viewId) }
  /** The project part of a view's key: none for a window view. */
  projectOf(viewId: string): string | null { return this.windowViews.has(viewId) ? null : this.root }
  key(provider: string | undefined, id: string, extensionId = ""): string { return new ViewOwnerKey(extensionId, provider ?? "anonymous", id, this.projectOf(id)).storage() }

  roots(viewId?: string): string[] {
    if (viewId !== undefined && this.windowViews.has(viewId)) return []
    const root = this.host?.getFolderPath()
    return root ? [root] : []
  }

  save(entries: PersistedPanel[]): void {
    if (!this.suspended && this.store?.available?.() !== false) this.store?.save(entries, this.root)
  }

  listen(clear: () => void, restore: (saved: PersistedPanel[]) => void, persist: () => void): void {
    const recovered = this.store?.onRecovery?.(() => { restore(this.load()) })
    const select = this.host?.onDidSelectFolder ?? this.host?.onDidChangeFolder
    const folders = select?.call(this.host, root => {
      if (root === this.root) return
      persist()
      this.suspended = true
      try { clear() } finally {
        this.root = root
        this.suspended = false
      }
      restore(this.load())
    })
    this.unsubscribe = () => { recovered?.(); folders?.() }
  }

  dispose(): void {
    this.suspended = true
    this.unsubscribe?.()
  }
}
