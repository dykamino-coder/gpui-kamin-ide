// Bounded recent form snapshots. Eviction is allowed only after durable storage
// accepts the value; a failed write retains the accepted snapshot for retry.
import { ViewOwnerKey } from "./webview-key.js"
import type { WebviewStore } from "./webview-types.js"

const RECENT_STATES = 8
const STATE_BYTES = 8388608
const stateBytes = (value: unknown): number => {
  const serialized = JSON.stringify(value) as string | undefined
  return serialized === undefined ? 0 : Buffer.byteLength(serialized)
}

export class WebviewStateCache extends Map<string, unknown> {
  constructor(private readonly store?: WebviewStore) { super() }

  private readonly sizes = new Map<string, number>()
  private bytes = 0

  restore(key: string, current: () => boolean, resolve: (state: unknown) => void): void {
    const cached = this.has(key)
    const state = cached ? this.get(key) : this.store?.loadViewState?.(key)
    const deliver = (value: unknown) => {
      if (!current()) return
      // A renderer snapshot (even an explicit clear) wins over a slow read.
      if (this.has(key)) value = this.get(key)
      if (value !== undefined || this.has(key)) this.remember(key, value)
      resolve(value)
    }
    if (state instanceof Promise) {
      void state.catch((error: unknown) => { console.warn("[webview] cannot restore draft", error) })
        .then(deliver).catch((error: unknown) => { console.warn("[webview] resolve failed", error) })
    } else deliver(state)
  }

  override set(key: string, state: unknown): this {
    const bytes = this.store?.queueViewState ? stateBytes(state) : undefined
    if (bytes !== undefined) this.store?.queueViewState?.(key, state, bytes)
    this.remember(key, state, bytes)
    return this
  }

  private discard(key: string): void {
    this.bytes -= this.sizes.get(key) ?? 0
    this.sizes.delete(key)
    super.delete(key)
  }

  private remember(key: string, state: unknown, bytes?: number): void {
    this.discard(key)
    super.set(key, state)
    if (!this.store?.saveViewState && !this.store?.queueViewState) return
    const size = bytes ?? stateBytes(state)
    this.bytes += size
    this.sizes.set(key, size)
    for (const [oldKey, value] of this) {
      if (this.size <= RECENT_STATES && this.bytes <= STATE_BYTES) break
      if (oldKey === key) continue
      try {
        this.store.saveViewState?.(oldKey, value)
        this.discard(oldKey)
      } catch (error) { console.warn("[webview] retaining snapshot after failed eviction", error) }
    }
  }

  /** Clean shutdown archives accepted values, including explicit clears. */
  flush(): boolean {
    let accepted = true
    for (const [key, state] of this) {
      try { this.store?.saveViewState?.(key, state) }
      catch (error) { accepted = false; console.warn("[webview] retaining snapshot after failed shutdown write", error) }
    }
    return accepted
  }

  forgetOwner(extensionId: string, provider: string, viewId: string): void {
    for (const key of this.keys()) {
      const owner = ViewOwnerKey.parse(key)
      if (owner?.extensionId === extensionId && owner.providerPath === provider && owner.viewId === viewId) this.discard(key)
    }
    this.store?.forgetViewStates?.(extensionId, provider, viewId)
  }
}
