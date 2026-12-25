import { createApiReference } from '@scalar/api-reference'
import '@scalar/api-reference/style.css'
import { http, TOKEN_KEY } from './services/http'

// No body for these statuses (the Response constructor refuses one).
const NULL_BODY = new Set([101, 204, 205, 304])

/** The reference's requests (the specification and "Test request") go through
 *  the dashboard's one HTTP client, signed in with its token; it reaches only
 *  this server. */
async function bridgeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const request = new Request(typeof input === 'string' ? new URL(input, location.href) : input, init)
  const url = new URL(request.url, location.href)
  if (url.origin !== location.origin) return new Response(null, { status: 403, statusText: 'Only this server' })
  const headers: Record<string, string> = {}
  request.headers.forEach((value, name) => {
    headers[name] = value
  })
  const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.text()
  const response = await http().fetchResponse(
    url.pathname + url.search,
    { method: request.method, headers, ...(body !== undefined ? { body } : {}) },
    undefined,
    request.signal,
  )
  const type = response.headers.get('content-type')
  return new Response(NULL_BODY.has(response.status) ? null : await response.text(), {
    status: response.status,
    headers: type ? { 'content-type': type } : {},
  })
}

createApiReference('#api-reference', {
  url: '/api/openapi.json',
  withDefaultFonts: false,
  hideClientButton: true,
  persistAuth: false,
  customFetch: bridgeFetch,
  authentication: {
    preferredSecurityScheme: 'adminBearer',
    securitySchemes: {
      adminBearer: { token: localStorage.getItem(TOKEN_KEY) ?? '' },
    },
  },
})
