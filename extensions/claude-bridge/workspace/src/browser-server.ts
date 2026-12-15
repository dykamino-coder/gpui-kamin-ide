import { tokenHash } from '../../server/src/shared/sync-namespace.js'
import { createWorkspaceRedactor, WORKSPACE_CREDENTIAL } from './workspace-credentials.js'
import { createServerHttp } from '../../extension/src/server-http.js'
import type { ServerFetchInit } from '../../extension/src/main/sync/request-auth.js'
import type { WorkspaceBackend } from './protocol.js'

/** Browser API callers cannot choose the HTTP destination or recover host credentials. */
export function withBrowserServer(backend: WorkspaceBackend, options: { serverUrl: string; token: string }): WorkspaceBackend {
  const { serverUrl, token } = options
  const redact = createWorkspaceRedactor(token)
  const url = new URL(serverUrl)
  url.protocol = url.protocol === 'wss:' ? 'https:' : url.protocol === 'ws:' ? 'http:' : url.protocol
  url.pathname = '/'; url.search = ''; url.hash = ''
  const http = createServerHttp(url.href, token, { pinned: true, maxBytes: 8 * 1024 * 1024 })
  // The shared sync UI hashes its config token. Browser config contains only a
  // placeholder; translate that namespace here without exposing the credential.
  const browserSync = `/api/sync/${tokenHash(WORKSPACE_CREDENTIAL)}/`
  const hostSync = `/api/sync/${tokenHash(token)}/`
  return { attach(view) {
    const inner = backend.attach(view)
    const pending = new Map<string, AbortController>()
    let closed = false
    return {
      async receive(frame) {
        if (closed) throw new Error('Browser view closed')
        if (frame.kind === 'invoke-release') {
          const active = pending.get(frame.generation + ':' + frame.id)
          if (active) { active.abort(); return }
        }
        if (frame.kind !== 'invoke' || !['bridge:create-token', 'bridge:server-version', 'bridge:server-fetch'].includes(frame.channel)) {
          await inner.receive(frame); return
        }
        const key = frame.generation + ':' + frame.id
        if (pending.has(key)) throw new Error('Duplicate server request')
        const controller = new AbortController()
        pending.set(key, controller)
        const { signal } = controller
        try {
          let result: unknown
          if (frame.channel === 'bridge:create-token') {
            if (typeof frame.args[1] !== 'string') throw new Error('Expected a token name')
            result = await http.createToken(frame.args[1], signal)
          } else if (frame.channel === 'bridge:server-version') result = await http.serverVersion(signal)
          else {
            const requestedRoute = frame.args[1]
            if (typeof requestedRoute !== 'string') throw new Error('Expected a Bridge API path')
            const route = requestedRoute.startsWith(browserSync)
              ? hostSync + requestedRoute.slice(browserSync.length) : requestedRoute
            let init = frame.args[2] as ServerFetchInit | undefined
            if (init && (typeof init !== 'object' || Array.isArray(init))) throw new Error('Invalid HTTP request')
            if (init?.headers) init = { ...init, headers: Object.fromEntries(Object.entries(init.headers).map(([key, value]) => [key,
              key.toLowerCase() === 'authorization' && value === `Bearer ${WORKSPACE_CREDENTIAL}` ? `Bearer ${token}` : value])) }
            if (route === '/api/dashboard/tokens/resolve' && init?.body) {
              const body = JSON.parse(init.body)
              if (body.token === WORKSPACE_CREDENTIAL) init = { ...init, body: JSON.stringify({ ...body, token }) }
            }
            result = await http.serverFetch(route, init, signal)
          }
          if (!signal.aborted) await view.postMessage({ kind: 'invoke-reply', id: frame.id, generation: frame.generation, ok: true, result: redact(result) })
        } catch {
          if (!signal.aborted) await view.postMessage({ kind: 'invoke-reply', id: frame.id, generation: frame.generation, ok: false, error: 'Bridge server request failed' })
        } finally {
          pending.delete(key)
        }
      },
      dispose() {
        if (closed) return
        closed = true
        for (const controller of pending.values()) controller.abort()
        pending.clear()
        inner.dispose()
      },
    }
  } }
}
