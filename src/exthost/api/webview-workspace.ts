// A restoration list belongs to its captured root, including during cancellation.
import { ViewOwnerKey } from "./webview-key.js"
import type { PersistedPanel, WebviewStore, WorkspaceRootsHost } from "./webview-types.js"

export class WebviewWorkspace {
  private root: string | null
  private suspended = false
  private unsubscribe: (() => void) | undefined

  constructor(private readonly host?: WorkspaceRootsHost, private readonly store?: WebviewStore) {
    this.root = host?.getFolderPath() ?? null
  }

  load(): PersistedPanel[] { return this.store?.load(this.root) ?? [] }

  project(): string | null { return this.root }
  active(): boolean { return !this.suspended }
  key(provider: string | undefined, id: string, extensionId = ""): string { return new ViewOwnerKey(extensionId, provider ?? "anonymous", id, this.root).storage() }

  roots(): string[] {
    const root = this.host?.getFolderPath()
    return root ? [root] : []
  }

  save(entries: PersistedPanel[]): void {
    if (!this.suspended) this.store?.save(entries, this.root)
  }

  listen(clear: () => void, restore: (saved: PersistedPanel[]) => void, persist: () => void): void {
    this.unsubscribe = this.host?.onDidChangeFolder?.(root => {
      if (root === this.root) return
      persist()
      this.suspended = true
      try { clear() } finally {
        this.root = root
        this.suspended = false
      }
      restore(this.load())
    })
  }

  dispose(): void {
    this.suspended = true
    this.unsubscribe?.()
  }
}
