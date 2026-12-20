// One saved entry remains pending until its serializer completes successfully.
import type { PersistedPanel } from "./webview.js"

const RETRY_DELAY_MS = 500
const MAX_ATTEMPTS = 4

export type ChooseLegacyOwner = (entry: PersistedPanel, owners: string[]) => Promise<string | undefined>

interface Serializer {
  deserializeWebviewPanel: (panel: unknown, state: unknown) => void | Promise<void>
}
interface Registration { serializer: Serializer; extensionRoot: string | undefined; extensionId: string | undefined }
interface Attempt { panel: unknown; finish: (success: boolean) => void }
const key = (extensionId: string, viewType: string): string => JSON.stringify([extensionId, viewType])
const entryKey = (entry: PersistedPanel): string | undefined => entry.extensionId === undefined
  ? undefined : key(entry.extensionId, entry.viewType)

export class WebviewRestoration {
  private readonly pending: Set<PersistedPanel>
  private readonly running = new Map<PersistedPanel, { registration: Registration; cancel: () => void }>()
  private readonly serializers = new Map<string, Registration>()
  private ready = false
  private activate: ((viewType: string) => Promise<void>) | undefined
  private readonly activating = new Set<string>()
  private readonly choosing = new Set<PersistedPanel>()
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private readonly failures = new Map<PersistedPanel, { count: number; next: number }>()

  constructor(saved: PersistedPanel[], private readonly create: (entry: PersistedPanel, registration: Registration) => Attempt, private readonly chooseLegacyOwner?: ChooseLegacyOwner) {
    this.pending = new Set(saved)
  }

  entries(): PersistedPanel[] { return [...this.pending] }

  register(viewType: string, serializer: Serializer, extensionRoot?: string, extensionId?: string): { dispose: () => void } {
    const registration = { serializer, extensionRoot, extensionId }
    const registrationKey = key(extensionId ?? "", viewType)
    this.serializers.set(registrationKey, registration)
    for (const entry of this.pending) if (entryKey(entry) === registrationKey) this.failures.delete(entry)
    for (const [entry, attempt] of this.running) {
      if (entryKey(entry) !== registrationKey) continue
      this.running.delete(entry)
      attempt.cancel()
    }
    if (this.ready) this.retry(viewType)
    return { dispose: () => {
      if (this.serializers.get(registrationKey) !== registration) return
      this.serializers.delete(registrationKey)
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
    this.choosing.clear()
    this.failures.clear()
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
      const ownedKey = entryKey(entry)
      // A sole registered owner is unambiguous; ask before disclosing to one of several.
      if (ownedKey === undefined) {
        if (!this.choosing.has(entry)) {
          this.choosing.add(entry)
          void (async () => {
            await this.activate?.(entry.viewType)
            const owners = [...this.serializers].flatMap(([k, r]) => r.extensionId && k === key(r.extensionId, entry.viewType) ? [r.extensionId] : [])
            if (!owners.length) { this.choosing.delete(entry); return }
            if (!this.pending.has(entry)) return
            const owner = owners.length === 1 ? owners[0] : await this.chooseLegacyOwner?.(entry, owners)
            if (!owner || !owners.includes(owner) || !this.pending.has(entry)) return
            entry.extensionId = owner
            this.retry(entry.viewType)
          })().catch((error: unknown) => { console.warn("webview: legacy restoration choice failed", error) })
        }
        continue
      }
      const registration = this.serializers.get(ownedKey)
      if (!registration && this.activate && !this.activating.has(entry.viewType)) {
        this.activating.add(entry.viewType)
        void this.activate(entry.viewType).then(() => {
          // Registration itself retries; no loop if activation supplied no serializer.
          if (this.serializers.has(ownedKey)) this.retry(entry.viewType)
        }).catch((error: unknown) => { console.warn("webview: activation failed", entry.viewType, error) })
          .finally(() => { this.activating.delete(entry.viewType) })
      }
      if (!registration || this.running.has(entry)) continue
      const failure = this.failures.get(entry)
      if (failure && (failure.count >= MAX_ATTEMPTS || failure.next > Date.now())) continue
      let attempt: Attempt | undefined
      const running = { registration, cancelled: false, cancel: (): void => { running.cancelled = true; attempt?.finish(false) } }
      this.running.set(entry, running)
      const finish = (success: boolean, error?: unknown): void => {
        if (this.running.get(entry) !== running) return
        if (!success) console.warn("webview: serializer failed; saved panel remains pending", entry.viewType, error)
        if (success) { this.pending.delete(entry); this.failures.delete(entry) }
        else {
          const count = (this.failures.get(entry)?.count ?? 0) + 1
          this.failures.set(entry, { count, next: Date.now() + RETRY_DELAY_MS * 2 ** (count - 1) })
          if (count >= MAX_ATTEMPTS) console.warn("webview: automatic serializer retries exhausted; saved panel retained", entry.viewType)
        }
        this.running.delete(entry)
        attempt?.finish(success)
        this.scheduleRetry()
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
    this.scheduleRetry()
  }

  private scheduleRetry(): void {
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    const due = [...this.failures].filter(([entry, failure]) =>
      this.pending.has(entry) && !this.running.has(entry) && this.serializers.has(entryKey(entry) ?? "") && failure.count < MAX_ATTEMPTS)
      .map(([, failure]) => failure.next)
    if (due.length === 0) return
    this.retryTimer = setTimeout(() => { this.retryTimer = undefined; this.retry() }, Math.max(0, Math.min(...due) - Date.now()))
    this.retryTimer.unref()
  }
}
