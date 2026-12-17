export async function httpFetch(
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
  signal: AbortSignal | undefined,
  dispatcher: unknown,
) {
  try {
    return await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json, text/event-stream',
        ...headers,
      },
      body: JSON.stringify(body),
      signal,
      // Node's fetch option (undici); see fetch-deadline.ts.
      ...(dispatcher ? { dispatcher } : {}),
    } as RequestInit)
  } catch (err: any) {
    // Node's undici throws a bare `TypeError: fetch failed` with the real
    // cause buried on `.cause`. Unwrap it so the user sees what actually
    // went wrong (DNS, connection refused, TLS error, etc.) in the MCP
    // test log instead of a useless "fetch failed".
    const cause: any = err?.cause
    const host = (() => { try { return new URL(url).host } catch { return url } })()
    const parts: string[] = []
    parts.push(err instanceof Error ? err.message : String(err))
    if (cause?.code) parts.push(`code=${cause.code}`)
    if (cause?.errno) parts.push(`errno=${cause.errno}`)
    if (cause?.hostname) parts.push(`host=${cause.hostname}`)
    if (cause?.syscall) parts.push(`syscall=${cause.syscall}`)
    if (cause?.address) parts.push(`addr=${cause.address}`)
    if (cause?.port) parts.push(`port=${cause.port}`)
    if (cause instanceof Error && cause.message && cause.message !== err?.message) parts.push(`cause="${cause.message}"`)
    const detailed = parts.join(' · ')
    const wrapped = new Error(`POST ${url} → ${detailed}`)
    ;(wrapped as any).cause = cause ?? err
    ;(wrapped as any).hint = suggestFetchHint(cause, host)
    throw wrapped
  }
}

function suggestFetchHint(cause: any, host: string): string | null {
  if (!cause) return null
  const code = cause?.code || cause?.cause?.code
  if (code === 'ENOTFOUND') return `DNS lookup failed — is "${host}" reachable from this machine? (VPN or private DNS?)`
  if (code === 'ECONNREFUSED') return `Nothing listening on ${host} — check the port and that the service is running.`
  if (code === 'ECONNRESET') return `Connection reset by ${host} — remote closed mid-handshake (TLS mismatch, firewall, service crashed).`
  if (code === 'CERT_HAS_EXPIRED') return `TLS certificate has expired for ${host} — renew the certificate.`
  if (code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' || code === 'SELF_SIGNED_CERT_IN_CHAIN') {
    return `TLS certificate chain validation failed (${code}) — fix the server certificate chain or configure the issuing CA with NODE_EXTRA_CA_CERTS before starting the Bridge process.`
  }
  if (code === 'ETIMEDOUT') return `Connection to ${host} timed out — firewall or VPN may be blocking.`
  if (String(code).startsWith('DEPTH_ZERO')) return `TLS chain validation failed — likely missing private CA root.`
  return null
}
