// One saved entry remains pending until its serializer completes successfully.
import type { PersistedPanel } from "./webview.js"

const RETRY_DELAY_MS = 500

interface Serializer {
  deserializeWebviewPanel: (panel: unknown, state: unknown) => void | Promise<void>
}
interface Registration { serializer: Serializer; extensionRoot: string | undefined }
interface Attempt { panel: unknown; finish: (success: boolean) => void }

export class WebviewRestoration {
  private readonly pending: Set<PersistedPanel>
  private readonly running = new Map<PersistedPanel, { registration: Registration; cancel: () => void }>()
  private readonly serializers = new Map<string, Registration>()
  private ready = false
  private activate: ((viewType: string) => Promise<void>) | undefined
  private readonly activating = new Set<string>()
  private retryTimer: ReturnType<typeof setTimeout> | undefined

  constructor(saved: PersistedPanel[], private readonly create: (entry: PersistedPanel, registration: Registration) => Attempt) {
    this.pending = new Set(saved)
  }

  entries(): PersistedPanel[] { return [...this.pending] }

  register(viewType: string, serializer: Serializer, extensionRoot?: string): { dispose: () => void } {
    const registration = { serializer, extensionRoot }
    this.serializers.set(viewType, registration)
    for (const [entry, attempt] of this.running) {
      if (entry.viewType !== viewType) continue
      this.running.delete(entry)
      attempt.cancel()
    }
    if (this.ready) this.retry(viewType)
    return { dispose: () => {
      if (this.serializers.get(viewType) !== registration) return
      this.serializers.delete(viewType)
      for (const [entry, attempt] of this.running) {
        if (attempt.registration !== registration) continue
        this.running.delete(entry)
        attempt.cancel()
      }
    } }
  }

  replace(saved: PersistedPanel[]): void {
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    for (const [entry, attempt] of this.running) {
      this.running.delete(entry)
      attempt.cancel()
    }
    this.pending.clear()
    for (const entry of saved) this.pending.add(entry)
    if (this.ready) this.retry()
  }

  restore(activate?: (viewType: string) => Promise<void>): void {
    if (activate) this.activate = activate
    this.ready = true
    this.retry()
  }

  private retry(viewType?: string): void {
    for (const entry of this.pending) {
      if (viewType !== undefined && entry.viewType !== viewType) continue
      const registration = this.serializers.get(entry.viewType)
      if (!registration && this.activate && !this.activating.has(entry.viewType)) {
        this.activating.add(entry.viewType)
        void this.activate(entry.viewType).then(() => {
          // Registration itself retries; no loop if activation supplied no serializer.
          if (this.serializers.has(entry.viewType)) this.retry(entry.viewType)
        }).catch((error: unknown) => { console.warn("webview: activation failed", entry.viewType, error) })
          .finally(() => { this.activating.delete(entry.viewType) })
      }
      if (!registration || this.running.has(entry)) continue
      let attempt: Attempt | undefined
      const running = { registration, cancelled: false, cancel: (): void => { running.cancelled = true; attempt?.finish(false) } }
      this.running.set(entry, running)
      const finish = (success: boolean, error?: unknown): void => {
        if (this.running.get(entry) !== running) return
        if (!success) console.warn("webview: serializer failed; saved panel remains pending", entry.viewType, error)
        if (success) this.pending.delete(entry)
        this.running.delete(entry)
        attempt?.finish(success)
        if (!success && !this.retryTimer) {
          this.retryTimer = setTimeout(() => { this.retryTimer = undefined; this.retry() }, RETRY_DELAY_MS)
          this.retryTimer.unref()
        }
      }
      try {
        attempt = this.create(entry, registration)
        if (running.cancelled) { attempt.finish(false); continue }
        const result = registration.serializer.deserializeWebviewPanel(attempt.panel, entry.state)
        if (result) void Promise.resolve(result).then(() => { finish(true) }, (error: unknown) => { finish(false, error) })
        else finish(true)
      } catch (error) {
        finish(false, error)
      }
    }
  }
}
