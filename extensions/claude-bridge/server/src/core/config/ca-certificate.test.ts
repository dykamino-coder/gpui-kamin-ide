import 'reflect-metadata'
import { webcrypto, X509Certificate } from 'node:crypto'
import * as x509 from '@peculiar/x509'
import { beforeAll, describe, expect, it } from 'vitest'
import { mintLeafCert } from '../proxy/leaf-cert'
import { caCertificates } from './ca-certificate'

const DAY = 86_400_000
const alg = {
  name: 'RSASSA-PKCS1-v1_5',
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: 'SHA-256',
}

async function authority(name: string, from: number, to: number) {
  const keys = (await webcrypto.subtle.generateKey(alg, true, ['sign', 'verify'])) as CryptoKeyPair
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: '01',
    name: `CN=${name}`,
    keys,
    signingAlgorithm: alg,
    notBefore: new Date(Date.now() + from),
    notAfter: new Date(Date.now() + to),
    extensions: [new x509.BasicConstraintsExtension(true, undefined, true)],
  })
  const pkcs8 = Buffer.from(await webcrypto.subtle.exportKey('pkcs8', keys.privateKey)).toString('base64')
  return { certPem: cert.toString('pem'), keyPem: `-----BEGIN PRIVATE KEY-----\n${pkcs8}\n-----END PRIVATE KEY-----\n` }
}

let root: { certPem: string; keyPem: string }
beforeAll(async () => {
  x509.cryptoProvider.set(webcrypto as unknown as Crypto)
  root = await authority('Corp Root', -DAY, DAY)
}, 30_000)

describe('a CA given in the dashboard', () => {
  it('takes pasted text with surrounding noise and shows subject, issuer and expiry', () => {
    const { pem, certificates } = caCertificates(`Here it is:\n${root.certPem}\nthanks`)
    expect(pem.trim()).toBe(root.certPem.trim())
    expect(certificates).toEqual([expect.objectContaining({ subject: 'Corp Root', issuer: 'Corp Root' })])
    expect(Date.parse(certificates[0]!.validTo)).toBeGreaterThan(Date.now())
  })

  it('takes a DER file and stores it as PEM', () => {
    const der = new X509Certificate(root.certPem).raw
    expect(caCertificates(der).pem).toMatch(/^-----BEGIN CERTIFICATE-----/)
  })

  it('refuses a site certificate, naming it', async () => {
    const leaf = await mintLeafCert('chatgpt.com', { ...root, certPath: '', keyPath: '' })
    expect(() => caCertificates(leaf.certPem)).toThrow(/"chatgpt\.com" is a site certificate, not a CA/)
  })

  it('refuses an expired or not yet valid CA', async () => {
    const old = await authority('Old Root', -3 * DAY, -DAY)
    expect(() => caCertificates(old.certPem)).toThrow(/"Old Root" expired on/)
    const future = await authority('Future Root', DAY, 3 * DAY)
    expect(() => caCertificates(future.certPem)).toThrow(/"Future Root" is not valid before/)
  })

  it('refuses text without a certificate and a damaged one', () => {
    expect(() => caCertificates('hello')).toThrow(/No certificate found/)
    expect(() => caCertificates('-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----')).toThrow(
      /could not be read/,
    )
  })
})
