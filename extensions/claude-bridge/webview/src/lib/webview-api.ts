// The single `acquireVsCodeApi()` handle for the whole webview. VS Code (and
// KaminIDE) allow it to be called EXACTLY ONCE per webview — everything that
// needs postMessage or persisted state imports it from here. In a non-webview
// context (e.g. a unit test) it falls back to an in-memory stub.
import type { ProgramFrame } from '@kamin/bridge-contracts/program-question'
import type { WorkspacePageSends } from '@kamin/bridge-contracts/workspace-protocol'
export interface WebviewApi {
  postMessage: (msg: unknown) => void
  getState: () => unknown
  setState: (state: unknown) => void
  /** Browser sockets deliver through a private subscription, never window messages. */
  onHostMessage?: (receive: (frame: unknown) => void) => () => void
  onDisconnect?: (receive: () => void) => () => void
}

/** What a page tells the frame that embeds it (the KaminIDE shell): painted, busy,
 *  a heap probe's answer, a tooltip to draw across the iframe edge. */
export type FrameHostMessage =
  | { __kaminReady: true }
  | { __kaminBusy: boolean }
  | { __kaminPong: true; heapMB: number | undefined; retention: import('./host-ready').FrameRetention | undefined }
  | { __kaminTooltip: true; text: string; rect: { left: number; top: number; right: number; bottom: number; width: number; height: number } | undefined }

/** Tell the embedding frame. A page with no frame that handles it (standalone) loses nothing. */
export function postToFrameHost(message: FrameHostMessage): void {
  try { parent.postMessage(message, '*') } catch { /* no parent */ }
}

/** Program dialogs are owned by the native extension, never a workspace socket. */
export function sendToProgram(message: ProgramFrame): void {
  if (isBrowserHost()) throw new Error('No native dialogs in a browser')
  vscodeApi.postMessage(message)
}

/** A fire-and-forget frame to the workspace host over `api`, for channels outside the page API. */
export function sendToWorkspaceHost<C extends keyof WorkspacePageSends>(
  api: Pick<WebviewApi, 'postMessage'>, channel: C, ...args: WorkspacePageSends[C]
): void {
  api.postMessage({ kind: 'send', channel, args })
}

const acquire = (globalThis as { acquireVsCodeApi?: () => WebviewApi }).acquireVsCodeApi
let browserInstalled = false
function resolve(): WebviewApi {
  if (typeof acquire === "function") return acquire()
  let mem: unknown
  return { postMessage: () => {}, getState: () => mem, setState: (s) => { mem = s } }
}

export let vscodeApi: WebviewApi = resolve()

/** Presentation only: the workspace host owns the browser connection. */
export function isBrowserHost(): boolean {
  return browserInstalled
}

// Console focus belongs to this page. A compact layout must not activate
// the console in another window that happens to show the same chat.
let showConsole: ((tabId: string) => void) | undefined
export function onBrowserConsoleRequest(show: (tabId: string) => void): () => void {
  showConsole = show
  return () => { if (showConsole === show) showConsole = undefined }
}

/** Called by the browser entry before importing the shared renderer. */
export function installBrowserApi(api: WebviewApi): void {
  if (typeof acquire === 'function' || browserInstalled) throw new Error('Bridge API already installed')
  if (!api.onHostMessage || !api.onDisconnect) throw new Error('Browser API requires a private receive path')
  browserInstalled = true
  vscodeApi = {
    getState: () => api.getState(),
    setState: state => api.setState(state),
    onHostMessage: api.onHostMessage.bind(api),
    onDisconnect: api.onDisconnect.bind(api),
    postMessage(message) {
      const frame = message as { kind?: string; channel?: string; args?: unknown[] } | null
      if (frame?.kind === 'send' && frame.channel === 'bridge:open-console') {
        const id = frame.args?.[0]
        if (typeof id === 'string' && id) showConsole?.(id)
        return
      }
      api.postMessage(message)
    },
  }
}
