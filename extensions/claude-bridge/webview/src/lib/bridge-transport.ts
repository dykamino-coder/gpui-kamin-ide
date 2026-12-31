import { batch } from '@preact/signals'
// postMessage transport for the Bridge webview ↔ extension host. The core is
// shared with @kaminide/bridge-browser-client (browser-client/src/transport.ts).
// The port reads `vscodeApi` live: the browser entry installs its socket before
// importing the renderer, and tests replace the module.
import { stampEnter } from './native-send'
import './page-ending' // its listener comes before the one that ends the transport
import { vscodeApi } from './webview-api.js'
import type { HostPort } from '@kamin/bridge-browser-client/socket'
import { createBridgeTransport } from '@kamin/bridge-browser-client/transport'
import { showToast } from '../signals/toasts'
import { workspaceOnline } from '../signals/connection'

const port: HostPort = {
  postMessage: (message) => vscodeApi.postMessage(stampEnter(message)),
  getState: () => vscodeApi.getState(),
  setState: (state) => vscodeApi.setState(state),
  get onHostMessage() {
    return vscodeApi.onHostMessage?.bind(vscodeApi)
  },
  get onDisconnect() {
    if (vscodeApi.onDisconnect) return vscodeApi.onDisconnect.bind(vscodeApi)
    if (typeof window === 'undefined') return undefined
    return (receive: () => void) => {
      window.addEventListener('kamin-host-replaced', receive)
      return () => window.removeEventListener('kamin-host-replaced', receive)
    }
  },
}
// The person reads the reason, once: here, or where the caller shows it
// (own-errors.ts). The request's name is for the console and the host's log.
function reportFailure(channel: string, reason: string, shown: boolean): void {
  console.error(`[bridge] ${channel}: ${reason}`)
  // Without a connection the page says that itself (signals/lost-link.ts).
  if (!shown && workspaceOnline.peek()) showToast({ type: 'error', title: reason, duration: 0 })
}
const transport = createBridgeTransport(port, typeof window === 'undefined' ? undefined : window, reportFailure,
  batch, // paint consecutive history frames together
)

// The native transport reports a dispatched frame whose outcome it gave up on;
// its caller must fail visibly instead of waiting forever.
if (typeof window !== 'undefined') {
  ;(window as unknown as { __kaminDeliveryExpired?: (msg: unknown) => void }).__kaminDeliveryExpired = (msg) =>
    transport.undelivered(msg)
}
export const inv = transport.inv
export const invShown = transport.invShown
export const snd = transport.snd
export const sub = transport.sub
