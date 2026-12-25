import { describe, expect, it } from 'vitest'
import { proxyTrustError, untrustedChain, untrustedProxyText, untrustedRootCode } from '../tls-trust'

describe('one untrusted-chain classifier for the three engines', () => {
  it.each([
    'x509: certificate signed by unknown authority',
    'invalid peer certificate: UnknownIssuer',
    'unable to get local issuer certificate',
    'self-signed certificate in certificate chain',
    'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
    'Account check failed: TLS certificate verification failed',
  ])('recognises %s', (text) => expect(untrustedChain(text)).not.toBeNull())

  it('leaves other failures alone', () => {
    for (const text of [
      'connect ECONNREFUSED',
      'certificate has expired',
      'Hostname/IP does not match certificate',
      '',
    ])
      expect(untrustedChain(text)).toBeNull()
    expect(untrustedRootCode('CERT_HAS_EXPIRED')).toBe(false)
    expect(untrustedRootCode('ERR_TLS_CERT_ALTNAME_INVALID')).toBe(false)
  })

  it('reads the issuer Go names', () => {
    expect(
      untrustedChain(
        'x509: certificate signed by unknown authority (while trying to verify candidate authority certificate "Corp Root")',
      ),
    ).toEqual({ issuer: 'Corp Root' })
  })

  it('says what re-signs and where to upload its root', () => {
    expect(untrustedProxyText({ issuer: 'Corp Root', subject: 'chatgpt.com' })).toBe(
      'The proxy re-signs TLS with "Corp Root" (certificate for "chatgpt.com"); upload its root certificate in Settings → Network / Proxy → CA Certificate.',
    )
    expect(untrustedProxyText()).toMatch(/^The proxy re-signs TLS with a certificate this engine does not trust;/)
  })

  it('replaces only a failed probe whose presented root is untrusted', () => {
    const certificate = { authorized: false, issuer: 'Corp Root', subject: 'api.anthropic.com' }
    expect(proxyTrustError({ error: 'raw', code: 'SELF_SIGNED_CERT_IN_CHAIN', certificate })).toMatch(/"Corp Root"/)
    expect(proxyTrustError({ error: 'raw', code: 'CERT_HAS_EXPIRED', certificate })).toBeNull()
    expect(proxyTrustError({ error: null, code: 'SELF_SIGNED_CERT_IN_CHAIN', certificate })).toBeNull()
  })
})
