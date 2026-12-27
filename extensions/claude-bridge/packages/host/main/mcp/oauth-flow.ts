// MCP OAuth 2.0 authorization-code flow with PKCE.
//
// Standalone helpers — no host-runtime imports here, so the module can be tested
// against a mock OAuth server. Host integration (browser open and token
// storage) lives in `oauth-store.ts` and the UI wiring.

import { startCallbackServer } from './oauth-callback'
import { randomBytes, createHash } from 'crypto'
import { metadataCandidates } from './oauth-resource'

export interface OAuthServerMetadata {
  authorization_endpoint: string
  token_endpoint: string
  /** OAuth 2.1 draft — required if dynamic client registration is supported. */
  registration_endpoint?: string
  /** Space-separated string values; if omitted, servers fall back to provider defaults. */
  scopes_supported?: string[]
  code_challenge_methods_supported?: string[]
}

export interface OAuthTokens {
  access_token: string
  refresh_token?: string
  token_type?: string
  expires_in?: number
  /** Populated by the helpers: absolute epoch ms when access_token expires. */
  expires_at?: number
  scope?: string
}

export interface OAuthAuthorizeParams {
  metadata: OAuthServerMetadata
  clientId: string
  /** Optional — confidential clients. Public clients (PKCE-only) omit this. */
  clientSecret?: string
  scope?: string
  /** Callback port; 0 = pick any free port. */
  callbackPort?: number
  /** Hook invoked with the authorization URL so the caller can open a browser. */
  openAuthorizationUrl: (url: string) => void | Promise<void>
  /** Signal to cancel a pending flow. */
  signal?: AbortSignal
  /** Optional server identifier — mixed into the state so two concurrent
   *  OAuth flows can't have their codes swapped. */
  serverId?: string
  /** RFC 8707: the MCP server the token is for (oauth-resource.ts). */
  resource?: string
}

export interface PkceChallenge {
  codeVerifier: string
  codeChallenge: string
  method: 'S256'
}

/** Generate a PKCE verifier + S256 challenge pair. */
export function generatePkce(): PkceChallenge {
  // 32 random bytes → 43-char base64url → meets RFC 7636 length requirements
  const verifier = base64UrlEncode(randomBytes(32))
  const challenge = base64UrlEncode(createHash('sha256').update(verifier).digest())
  return { codeVerifier: verifier, codeChallenge: challenge, method: 'S256' }
}

function base64UrlEncode(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function oauthRequest(signal: AbortSignal, fetchImpl: typeof fetch = fetch): typeof fetch {
  return (url, init) => fetchImpl(url, { ...init, signal })
}

/** The authorization server metadata, from a metadata URL or an issuer (RFC 8414, then OpenID Connect Discovery). */
export async function discoverAuthorizationServerMetadata(
  metadataOrIssuerUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<OAuthServerMetadata> {
  let failure = ''
  for (const url of metadataCandidates(metadataOrIssuerUrl)) {
    const res = await fetchImpl(url)
    if (!res.ok) { failure = `OAuth metadata fetch failed: HTTP ${res.status} for ${url}`; continue }
    const data = await res.json() as Partial<OAuthServerMetadata>
    if (!data.authorization_endpoint || !data.token_endpoint) throw new Error(`OAuth metadata missing required fields from ${url}`)
    return data as OAuthServerMetadata
  }
  throw new Error(failure)
}

/**
 * Run the full authorization-code flow:
 *  1. Generate PKCE verifier + challenge
 *  2. Start local HTTP server on `callbackPort`
 *  3. Invoke `openAuthorizationUrl(authUrl)` so caller can launch the browser
 *  4. Wait for the `/callback?code=...&state=...` redirect
 *  5. Exchange code for tokens at `token_endpoint`
 */
export async function authorize(params: OAuthAuthorizeParams, fetchImpl: typeof fetch = fetch): Promise<OAuthTokens> {
  const { metadata, clientId, clientSecret, scope, openAuthorizationUrl, signal } = params
  signal?.throwIfAborted()
  const pkce = generatePkce()
  // Bind serverId into the random state so a malicious AS can't swap a
  // code issued for server A onto server B's in-flight flow.
  const stateSuffix = params.serverId ? '.' + base64UrlEncode(Buffer.from(params.serverId, 'utf-8')) : ''
  const state = base64UrlEncode(randomBytes(16)) + stateSuffix

  const { server, port, codePromise } = await startCallbackServer(params.callbackPort ?? 0, state)
  let abort!: () => void
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(signal?.reason)
  })

  try {
    const redirectUri = `http://localhost:${port}/callback`
    const authUrl = buildAuthorizationUrl(metadata.authorization_endpoint, {
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      code_challenge: pkce.codeChallenge,
      code_challenge_method: pkce.method,
      state,
      ...(scope ? { scope } : {}),
      ...(params.resource ? { resource: params.resource } : {}),
    })

    signal?.throwIfAborted()
    signal?.addEventListener('abort', abort, { once: true })
    const opening = Promise.resolve().then(() => {
      signal?.throwIfAborted()
      return openAuthorizationUrl(authUrl)
    })
    const [{ code }] = await Promise.race([Promise.all([codePromise, opening]), stopped])
    signal?.throwIfAborted()

    // Exchange code for tokens
    const tokens = await exchangeCodeForTokens(metadata.token_endpoint, {
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: pkce.codeVerifier,
      ...(clientSecret ? { client_secret: clientSecret } : {}),
      ...(params.resource ? { resource: params.resource } : {}),
    }, fetchImpl, signal)
    signal?.throwIfAborted()
    return tokens
  } finally {
    signal?.removeEventListener('abort', abort)
    server.close()
  }
}

export function buildAuthorizationUrl(authorizeEndpoint: string, params: Record<string, string>): string {
  const u = new URL(authorizeEndpoint)
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v)
  return u.toString()
}

export async function exchangeCodeForTokens(
  tokenEndpoint: string,
  body: Record<string, string>,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<OAuthTokens> {
  const form = new URLSearchParams()
  for (const [k, v] of Object.entries(body)) form.set(k, v)

  const res = await fetchImpl(tokenEndpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Accept': 'application/json',
    },
    body: form.toString(),
    signal,
  })

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`Token exchange failed: HTTP ${res.status} — ${text.slice(0, 200)}`)
  }

  const data = await res.json() as OAuthTokens
  // Strict shape check: some providers return 200 with a null / empty-string
  // access_token on soft failure — if we don't catch it here, the manager
  // later sends `Authorization: Bearer null` to the MCP server.
  if (typeof data.access_token !== 'string' || data.access_token.length === 0) {
    throw new Error('Token response missing or empty access_token')
  }
  if (data.refresh_token !== undefined && typeof data.refresh_token !== 'string') {
    throw new Error('Token response has non-string refresh_token')
  }
  if (data.expires_in) {
    data.expires_at = Date.now() + data.expires_in * 1000
  }
  return data
}

export { registerOAuthClient, type DynamicClientRegistration } from './oauth-registration'

/** Refresh an access token using the refresh_token grant. */
export async function refreshAccessToken(
  tokenEndpoint: string,
  clientId: string,
  refreshToken: string,
  clientSecret?: string,
  fetchImpl: typeof fetch = fetch,
  resource?: string,
): Promise<OAuthTokens> {
  const tokens = await exchangeCodeForTokens(tokenEndpoint, {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: clientId,
    ...(clientSecret ? { client_secret: clientSecret } : {}),
    ...(resource ? { resource } : {}),
  }, fetchImpl)
  // Some providers omit refresh_token on refresh response — keep the old one.
  if (!tokens.refresh_token) tokens.refresh_token = refreshToken
  return tokens
}
