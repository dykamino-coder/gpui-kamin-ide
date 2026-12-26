// One classifier for "the certificate chain is not trusted" across the three
// engines and Bridge itself, so the Network check, the dashboard console and
// the engine card name the same cause and the same remedy.
//
//   Go (agy):        x509: certificate signed by unknown authority [(... candidate authority certificate "Corp CA")]
//   Rust (codex):    invalid peer certificate: UnknownIssuer
//   Node (claude, Bridge): unable to get local issuer certificate | self-signed certificate in certificate chain
//                    | UNABLE_TO_GET_ISSUER_CERT_LOCALLY | SELF_SIGNED_CERT_IN_CHAIN | ...
//   Bridge category: TLS certificate verification failed (engine/account-error.ts)

const UNTRUSTED = [
  /x509: certificate signed by unknown authority/i,
  /certificate signed by unknown authority/i,
  /UnknownIssuer/,
  /unable to get (local )?issuer certificate/i,
  /self[- ]signed certificate in certificate chain/i,
  /unable to verify the first certificate/i,
  /\b(UNABLE_TO_GET_ISSUER_CERT(_LOCALLY)?|SELF_SIGNED_CERT_IN_CHAIN|DEPTH_ZERO_SELF_SIGNED_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE)\b/,
  /TLS certificate verification failed/i,
]

export interface UntrustedChain {
  /** The issuing CA when the raw message names it (Go names a candidate authority). */
  issuer?: string
}

/** Whether `text` reports a chain whose root the client does not trust. */
export function untrustedChain(text: string | null | undefined): UntrustedChain | null {
  if (!text || !UNTRUSTED.some((pattern) => pattern.test(text))) return null
  const issuer = /candidate authority certificate "([^"]+)"/.exec(text)?.[1]
  return issuer ? { issuer } : {}
}

/** Whether a Node TLS authorization code means an untrusted root (not expiry or a name mismatch). */
export function untrustedRootCode(code: string | null | undefined): boolean {
  return (
    !!code &&
    /^(UNABLE_TO_GET_ISSUER_CERT(_LOCALLY)?|SELF_SIGNED_CERT_IN_CHAIN|DEPTH_ZERO_SELF_SIGNED_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE)$/.test(
      code,
    )
  )
}

export const CA_SETTINGS_PLACE = 'Settings → Network / Proxy → CA Certificate'

/** The person-facing cause and remedy. */
export function untrustedProxyText(certificate?: { issuer?: string | null; subject?: string | null } | null): string {
  const issuer = certificate?.issuer?.trim()
  const subject = certificate?.subject?.trim()
  const by = issuer ? `with "${issuer}"` : 'with a certificate this engine does not trust'
  const what = subject ? ` (certificate for "${subject}")` : ''
  return `The proxy re-signs TLS ${by}${what}; upload its root certificate in ${CA_SETTINGS_PLACE}.`
}

/** A failed probe whose presented chain has an untrusted root: the named cause instead of the raw error. */
export function proxyTrustError(result: {
  error: string | null
  code: string | null
  certificate: { authorized: boolean; issuer?: string | null; subject?: string | null } | null
}): string | null {
  if (!result.error || result.certificate?.authorized !== false || !untrustedRootCode(result.code)) return null
  return untrustedProxyText(result.certificate)
}
