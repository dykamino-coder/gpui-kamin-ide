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

  override get(key: string): unknown {
    if (!super.has(key)) {
      const state = this.store?.loadViewState?.(key)
      if (state !== undefined) this.set(key, state)
    } else {
      const state = super.get(key)
      super.delete(key)
      super.set(key, state)
    }
    return super.get(key)
  }

  override set(key: string, state: unknown): this {
    super.delete(key)
    super.set(key, state)
    if (!this.store?.saveViewState) return this
    let bytes = [...this.values()].reduce<number>((sum, value) => sum + stateBytes(value), 0)
    for (const [oldKey, value] of this) {
      if (this.size <= RECENT_STATES && bytes <= STATE_BYTES) break
      if (oldKey === key) continue
      try {
        this.store.saveViewState(oldKey, value)
        bytes -= stateBytes(value)
        super.delete(oldKey)
      } catch (error) { console.warn("[webview] retaining snapshot after failed eviction", error) }
    }
    return this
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
      if (owner?.extensionId === extensionId && owner.providerPath === provider && owner.viewId === viewId) super.delete(key)
    }
    this.store?.forgetViewStates?.(extensionId, provider, viewId)
  }
}
