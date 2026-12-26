import type { BridgeSocketOptions } from './socket'

// Keep the original key for the bundled page. Embedded clients may address
// several workspaces in one tab, including different prefixes on one gateway.
export function sessionStorageIdentity(socket: URL): NonNullable<BridgeSocketOptions['fileViewIdentity']> {
  const origin = socket.origin.replace(/^ws/, 'http')
  const local = typeof location !== 'undefined' && origin === location.origin && socket.pathname === '/bridge'
  const key = local ? 'workspace-file-view' : 'workspace-file-view:' + socket.origin + socket.pathname
  return {
    get() {
      try { return sessionStorage.getItem(key) ?? undefined } catch { return undefined }
    },
    set(id) {
      try { sessionStorage.setItem(key, id) } catch { /* host adopts detached views */ }
    },
  }
}
