import { responseText } from './response-text.js'
import { withSyncAuthorization, type ServerFetchInit } from './main/sync/request-auth.js'

export interface ServerHttpOptions { pinned?: boolean; maxBytes?: number }

/** Shared HTTP operations for native and browser client hosts. */
export function createServerHttp(httpBase: string, token?: string, options: ServerHttpOptions = {}) {
  const base = new URL(httpBase)
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) throw new Error('Invalid Bridge HTTP origin')
  function target(route: string): string {
    if (options.pinned && (!route.startsWith('/') || route.startsWith('//') || route.includes('\\'))) throw new Error('Expected a relative Bridge API path')
    const url = new URL(`${base.href.replace(/\/$/, '')}${route}`)
    if (options.pinned && url.origin !== base.origin) throw new Error('Bridge HTTP origin is pinned')
    return url.href
  }
  function fetchResponse(route: string, init?: ServerFetchInit, timeoutMs = 8000, signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(timeoutMs)
    const authenticated = withSyncAuthorization(route, init, token)
    return fetch(target(route), {
      method: authenticated?.method ?? 'GET', body: authenticated?.body,
      headers: authenticated?.headers ?? (authenticated?.body ? { 'Content-Type': 'application/json' } : undefined),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout, ...(options.pinned ? { redirect: 'error' as const } : {}),
    })
  }
  async function request(route: string, init?: ServerFetchInit, signal?: AbortSignal) {
    const response = await fetchResponse(route, init, undefined, signal)
    const text = await responseText(response, options.maxBytes)
    let data: unknown = null
    try { data = text ? JSON.parse(text) : null } catch { data = text }
    return { ok: response.ok, status: response.status, data }
  }
  return {
    fetchResponse,
    async createToken(name: string, signal?: AbortSignal) {
      const result = await request('/api/dashboard/tokens', { method: 'POST', body: JSON.stringify({ name }) }, signal)
      if (!result.ok) throw new Error(`HTTP ${result.status}`)
      return result.data
    },
    async serverVersion(signal?: AbortSignal) {
      for (const route of ['/api/bridge-version', '/health']) {
        if (signal?.aborted) return null
        try { const result = await request(route, undefined, signal); if (result.ok) return result.data } catch { /* try the legacy health endpoint */ }
      }
      return null
    },
    async serverFetch(route: string, init?: ServerFetchInit, signal?: AbortSignal) {
      try { return await request(route, init, signal) }
      catch (error) { return { ok: false, status: 0, data: null,
        error: options.pinned ? 'Bridge server request failed' : error instanceof Error ? error.message : String(error) } }
    },
  }
}
