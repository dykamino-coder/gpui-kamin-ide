// postMessage transport for the Bridge webview ↔ extension host. The core is
// shared with @kaminide/bridge-browser-client (browser-client/src/transport.ts).
// The port reads `vscodeApi` live: the browser entry installs its socket before
// importing the renderer, and tests replace the module.
import { vscodeApi } from './webview-api.js'
import type { HostPort } from '@kamin/bridge-browser-client/socket'
import { createBridgeTransport } from '@kamin/bridge-browser-client/transport'
import { showToast } from '../signals/toasts'

const port: HostPort = {
  postMessage: (message) => vscodeApi.postMessage(message),
  getState: () => vscodeApi.getState(),
  setState: (state) => vscodeApi.setState(state),
  get onHostMessage() {
    return vscodeApi.onHostMessage?.bind(vscodeApi)
  },
  get onDisconnect() {
    return vscodeApi.onDisconnect?.bind(vscodeApi)
  },
}
const transport = createBridgeTransport(port, typeof window === 'undefined' ? undefined : window, (channel, reason) =>
  showToast({ type: 'error', title: `Bridge: ${channel}`, message: reason, duration: 0 }),
  true, // paint consecutive history frames together
)

// The native transport reports a dispatched frame whose outcome it gave up on;
// its caller must fail visibly instead of waiting forever.
if (typeof window !== 'undefined') {
  ;(window as unknown as { __kaminDeliveryExpired?: (msg: unknown) => void }).__kaminDeliveryExpired = (msg) =>
    transport.undelivered(msg)
}
export const inv = transport.inv
export const snd = transport.snd
export const sub = transport.sub
