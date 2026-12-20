// What the MCP authorization specification requires of an OAuth client since
// 2025-06-18 (resource indicators) and 2025-11-25 (OpenID Connect discovery).
// https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization

/** The RFC 8707 resource indicator of an MCP server: its canonical URI
 *  (lowercase scheme and host, no fragment, no trailing slash). Sent in every
 *  authorization and token request, whether or not the server supports it. */
export function canonicalResource(serverUrl: string | undefined): string | undefined {
  if (!serverUrl) return undefined
  try {
    const url = new URL(serverUrl)
    url.hash = ''
    return url.toString().replace(/\/$/, '')
  } catch {
    return undefined
  }
}

/** Where an authorization server's metadata may be, in the order the MCP
 *  specification requires (RFC 8414 with path insertion, then OpenID Connect
 *  Discovery with path insertion, then appended). A metadata URL is used as is. */
export function metadataCandidates(issuerOrMetadataUrl: string): string[] {
  if (/\.well-known\/(oauth-authorization-server|openid-configuration)/.test(issuerOrMetadataUrl)) return [issuerOrMetadataUrl]
  const issuer = new URL(issuerOrMetadataUrl)
  const path = issuer.pathname.replace(/\/$/, '')
  if (!path) return [`${issuer.origin}/.well-known/oauth-authorization-server`, `${issuer.origin}/.well-known/openid-configuration`]
  return [
    `${issuer.origin}/.well-known/oauth-authorization-server${path}`,
    `${issuer.origin}/.well-known/openid-configuration${path}`,
    `${issuer.origin}${path}/.well-known/openid-configuration`,
    // Not in the specification's list; what this client used before, kept for servers that relied on it.
    `${issuer.origin}${path}/.well-known/oauth-authorization-server`,
  ]
}
