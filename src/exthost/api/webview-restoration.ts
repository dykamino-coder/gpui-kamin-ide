// One saved entry remains pending until its serializer completes successfully.
import type { PersistedPanel } from "./webview.js"

interface Serializer {
  deserializeWebviewPanel: (panel: unknown, state: unknown) => void | Promise<void>
}
interface Registration { serializer: Serializer; extensionRoot: string | undefined }
interface Attempt { panel: unknown; finish: (success: boolean) => void }

export class WebviewRestoration {
  private readonly pending: Set<PersistedPanel>
  private readonly running = new Set<PersistedPanel>()
  private readonly serializers = new Map<string, Registration>()
  private ready = false

  constructor(saved: PersistedPanel[], private readonly create: (entry: PersistedPanel, registration: Registration) => Attempt) {
    this.pending = new Set(saved)
  }

  entries(): PersistedPanel[] { return [...this.pending] }

  register(viewType: string, serializer: Serializer, extensionRoot?: string): { dispose: () => void } {
    const registration = { serializer, extensionRoot }
    this.serializers.set(viewType, registration)
    if (this.ready) this.retry(viewType)
    return { dispose: () => {
      if (this.serializers.get(viewType) === registration) this.serializers.delete(viewType)
    } }
  }

  restore(): void {
    this.ready = true
    this.retry()
  }

  private retry(viewType?: string): void {
    for (const entry of this.pending) {
      if (viewType !== undefined && entry.viewType !== viewType) continue
      const registration = this.serializers.get(entry.viewType)
      if (!registration || this.running.has(entry)) continue
      this.running.add(entry)
      let attempt: Attempt | undefined
      const finish = (success: boolean, error?: unknown): void => {
        if (!success) console.warn("webview: serializer failed; saved panel remains pending", entry.viewType, error)
        if (success) this.pending.delete(entry)
        this.running.delete(entry)
        attempt?.finish(success)
      }
      try {
        attempt = this.create(entry, registration)
        const result = registration.serializer.deserializeWebviewPanel(attempt.panel, entry.state)
        if (result) void Promise.resolve(result).then(() => { finish(true) }, (error: unknown) => { finish(false, error) })
        else finish(true)
      } catch (error) {
        finish(false, error)
      }
    }
  }
}
