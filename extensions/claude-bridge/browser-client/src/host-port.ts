/** Frame port between a transport and its host (VS Code webview API shape).
 * Kept independent of the socket adapter so native webview consumers do not
 * need the socket client's implementation or its TypeScript configuration. */
export interface HostPort {
  postMessage: (msg: unknown) => void
  getState: () => unknown
  setState: (state: unknown) => void
  /** Sockets deliver through a private subscription, never window messages. */
  onHostMessage?: (receive: (frame: unknown) => void) => () => void
  onDisconnect?: (receive: () => void) => () => void
}
