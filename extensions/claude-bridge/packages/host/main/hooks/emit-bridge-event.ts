// Tiny helper used by client-host code to fire a bridge-emit hook
// event. Posts to bridge's /api/hooks/emit/:event endpoint with the active
// session's bearer token. Fire-and-forget by design — never blocks the
// caller, errors are swallowed (a missing emit should never crash the app).

import { BridgeHttp, bridgeHttpBase } from '@kamin/bridge-client/transport/http'
import type { ConfigStore } from '../config/store'

let configStoreRef: ConfigStore | null = null

/** Wired once at app start so emit() can read the current bearer/url
 *  without a giant chain of constructor params from every call site. */
export function setHookEmitConfigStore(cs: ConfigStore): void {
  configStoreRef = cs
}

export function emitBridgeHookEvent(event: string, payload: Record<string, unknown> = {}): void {
  const cfg = configStoreRef?.get()
  if (!cfg?.serverUrl || !cfg?.token) return
  // Fire-and-forget; ignore every failure (an invalid origin included).
  try {
    void new BridgeHttp(bridgeHttpBase(cfg.serverUrl), undefined, { bearer: () => cfg.token })
      .call('hooks.emit', { params: { event }, json: payload })
      .catch(() => { /* swallow */ })
  } catch { /* swallow */ }
}
