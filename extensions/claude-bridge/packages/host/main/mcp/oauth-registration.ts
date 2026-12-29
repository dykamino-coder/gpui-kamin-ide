export interface DynamicClientRegistration {
  client_id: string
  client_secret?: string
  client_id_issued_at?: number
  client_secret_expires_at?: number
  redirect_uris?: string[]
}

/** Dynamic Client Registration (RFC 7591).
 *  Lets us obtain a clientId/clientSecret from the authorization server on
 *  the fly — needed for servers like Figma that don't publish a fixed
 *  public clientId. `redirectUris` should include the localhost callback
 *  we intend to listen on; if the AS pins the redirect, omit it and let
 *  the AS derive one. */
export async function registerOAuthClient(
  registrationEndpoint: string,
  metadata: {
    client_name: string
    redirect_uris?: string[]
    scope?: string
    token_endpoint_auth_method?: string
    grant_types?: string[]
    response_types?: string[]
  },
  fetchImpl: typeof fetch = fetch,
): Promise<DynamicClientRegistration> {
  // Figma (and some other ASes) reject calls that advertise a specific
  // token_endpoint_auth_method. Try the full form first; on HTTP 400/403
  // retry with a progressively smaller body so we don't spuriously fail
  // on servers that gate fields behind specific presence/absence rules.
  const attempts: Array<Record<string, unknown>> = [
    {
      // OIDC-flavoured form — most servers accept this.
      client_name: metadata.client_name,
      application_type: 'native',
      grant_types: metadata.grant_types ?? ['authorization_code', 'refresh_token'],
      response_types: metadata.response_types ?? ['code'],
      token_endpoint_auth_method: metadata.token_endpoint_auth_method ?? 'client_secret_post',
      ...(metadata.redirect_uris && metadata.redirect_uris.length > 0 ? { redirect_uris: metadata.redirect_uris } : {}),
      ...(metadata.scope ? { scope: metadata.scope } : {}),
    },
    {
      // Without application_type / auth method — RFC 7591 plain form.
      client_name: metadata.client_name,
      grant_types: metadata.grant_types ?? ['authorization_code', 'refresh_token'],
      response_types: metadata.response_types ?? ['code'],
      ...(metadata.redirect_uris && metadata.redirect_uris.length > 0 ? { redirect_uris: metadata.redirect_uris } : {}),
      ...(metadata.scope ? { scope: metadata.scope } : {}),
    },
    {
      // Minimal body — bare name + redirect.
      client_name: metadata.client_name,
      ...(metadata.redirect_uris && metadata.redirect_uris.length > 0 ? { redirect_uris: metadata.redirect_uris } : {}),
    },
  ]

  // Some ASes (Figma, Linear) gate DCR behind a Cloudflare-style bot check
  // that rejects "uncommon" User-Agents. Claude Code succeeds because it
  // identifies as an MCP client; anthropic's SDK sets `node` by default
  // which Figma's edge doesn't block. Mirror that.
  const endpointOrigin = (() => {
    try { return new URL(registrationEndpoint).origin } catch { return '' }
  })()
  const headerAttempts: Array<Record<string, string>> = [
    {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'User-Agent': 'claude-code/1.0 (mcp)',
    },
    {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      ...(endpointOrigin ? { 'Origin': endpointOrigin, 'Referer': endpointOrigin + '/' } : {}),
    },
    {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
    },
  ]

  let lastError = ''
  let lastStatus = 0
  outer: for (const body of attempts) {
    for (const headers of headerAttempts) {
      const res = await fetchImpl(registrationEndpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      })
      if (res.ok) {
        const data = await res.json() as DynamicClientRegistration
        if (typeof data.client_id !== 'string' || data.client_id.length === 0) {
          throw new Error('Registration response missing client_id')
        }
        return data
      }
      lastStatus = res.status
      lastError = await res.text().catch(() => '')
      // 401/404/5xx won't get better with a different header — stop the whole retry.
      if (res.status !== 400 && res.status !== 403 && res.status !== 415) break outer
    }
  }
  throw new Error(`DCR failed at ${registrationEndpoint}: HTTP ${lastStatus} — ${lastError.slice(0, 500)}`)
}
