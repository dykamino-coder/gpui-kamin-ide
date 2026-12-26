// A corporate CA given in the dashboard, uploaded (PEM or DER) or pasted as
// text. Only a usable CA is stored: a site certificate or an expired root
// would silently leave the engines failing with an untrusted chain.
import { X509Certificate } from 'node:crypto'
import { Buffer } from 'node:buffer'

export interface CaCertificateInfo {
  subject: string
  issuer: string
  validFrom: string
  validTo: string
  fingerprint: string
}

const PEM = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g

/** "CN=Corp Root\nO=Corp" → "Corp Root" (falls back to the whole name). */
function commonName(dn: string): string {
  return /(?:^|\n)CN=([^\n]+)/.exec(dn)?.[1]?.trim() || dn.replace(/\n/g, ', ')
}

function describe(cert: X509Certificate): CaCertificateInfo {
  return {
    subject: commonName(cert.subject),
    issuer: commonName(cert.issuer),
    validFrom: cert.validFrom,
    validTo: cert.validTo,
    fingerprint: cert.fingerprint256,
  }
}

/** The certificates in `content` as normalized PEM, refusing anything that is not a current CA. */
export function caCertificates(
  content: Buffer | string,
  now = Date.now(),
): { pem: string; certificates: CaCertificateInfo[] } {
  const text = typeof content === 'string' ? content : content.toString('latin1')
  const blocks = text.match(PEM) ?? []
  const certs: X509Certificate[] = []
  try {
    if (blocks.length) for (const block of blocks) certs.push(new X509Certificate(block))
    else if (Buffer.isBuffer(content) && content.length) certs.push(new X509Certificate(content))
  } catch {
    throw new Error('The certificate could not be read: it is damaged or not an X.509 certificate.')
  }
  if (!certs.length)
    throw new Error(
      'No certificate found. Upload a .pem/.crt/.cer file or paste text starting with -----BEGIN CERTIFICATE-----.',
    )
  for (const cert of certs) {
    const name = commonName(cert.subject)
    if (!cert.ca)
      throw new Error(
        `"${name}" is a site certificate, not a CA. Upload the root (or issuing) CA certificate of the proxy that re-signs TLS.`,
      )
    if (Date.parse(cert.validTo) < now) throw new Error(`"${name}" expired on ${cert.validTo}.`)
    if (Date.parse(cert.validFrom) > now) throw new Error(`"${name}" is not valid before ${cert.validFrom}.`)
  }
  return { pem: certs.map((cert) => cert.toString().trim()).join('\n') + '\n', certificates: certs.map(describe) }
}
