import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

/** The Bridge dashboard of the server behind `serverUrl` (ws(s)://host/ws/session). */
export function dashboardUrl(serverUrl: string): string {
  const base = serverUrl
    .trim()
    .replace(/^ws(s?):\/\//i, 'http$1://')
    .replace(/\/ws\/session\/?$/, '')
    .replace(/\/+$/, '')
  return `${base}/ui`
}

export function openBridgeDashboard(bridge: KaminBridgeApi): void {
  void bridge.getConfig()
    .then(cfg => { if (cfg?.serverUrl) return bridge.openExternal(dashboardUrl(cfg.serverUrl)) })
    .catch(() => { /* no server configured */ })
}
