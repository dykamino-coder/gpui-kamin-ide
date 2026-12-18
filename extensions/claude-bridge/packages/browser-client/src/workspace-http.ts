// The browser workspace host's HTTP methods for a page: its cookie session
// (sign-in, sign-out) and the preview. Each is a declared route of the one
// HTTP client, sent with the page's cookies and past the HTTP cache. The form,
// navigation and the words the user sees stay with the page.
import { BridgeHttp, type HttpFetch } from '@kamin/bridge-client/transport/http'
import { hostAddresses, type HostBase } from './address'
import type { PreviewState } from './types'

/** How a sign-in ended: signed in, a wrong token, or too many attempts. */
export type WorkspaceLogin = 'signed-in' | 'refused' | 'throttled'

export interface WorkspaceHttp {
  /** Whether the page's session is signed in. Throws when the host cannot say. */
  signedIn(): Promise<boolean>
  /** Signs in with the workspace token; the token goes only into this request's body. */
  login(token: string): Promise<WorkspaceLogin>
  /** Ends the page's session. Throws when the host refuses. */
  logout(): Promise<void>
  /** The preview's state. Throws `Preview is not configured` (404) or when the session is gone. */
  previewState(): Promise<PreviewState>
  /** Closes the preview. Throws when the host refuses. */
  unmountPreview(): Promise<void>
}

export interface WorkspaceHttpOptions {
  /** The page's address (default: this page). */
  origin?: string
  /** Where the host is served below the origin. */
  base?: HostBase
  /** A fetch that replaces the runtime's (a test, a proxy). */
  fetch?: HttpFetch
}

export function workspaceHttp(options: WorkspaceHttpOptions = {}): WorkspaceHttp {
  const addresses = hostAddresses(options.base, options.origin ?? location.href)
  const http = new BridgeHttp(addresses.http('/').href, undefined, {
    session: true,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  })
  return {
    async signedIn() {
      const answer = await http.call('workspace.session')
      if (!answer.ok) throw new Error('Session unavailable')
      return (answer.data as { authenticated?: unknown } | null)?.authenticated === true
    },
    async login(token) {
      const answer = await http.call('workspace.login', { json: { token } })
      return answer.ok ? 'signed-in' : answer.status === 429 ? 'throttled' : 'refused'
    },
    async logout() {
      const answer = await http.call('workspace.logout')
      if (!answer.ok) throw new Error('Sign-out failed')
    },
    async previewState() {
      const answer = await http.call('workspace.preview.state')
      if (!answer.ok) throw new Error(answer.status === 404 ? 'Preview is not configured' : 'Workspace session unavailable')
      return answer.data as PreviewState
    },
    async unmountPreview() {
      const answer = await http.call('workspace.preview.unmount')
      if (!answer.ok) throw new Error('Preview unmount failed')
    },
  }
}
