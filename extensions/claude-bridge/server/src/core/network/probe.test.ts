import 'reflect-metadata'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { webcrypto } from 'node:crypto'
import * as x509 from '@peculiar/x509'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { mintLeafCert } from '../proxy/leaf-cert'
import { probeAddress, sanitizeNetworkError } from './probe'
import { publicRoute, type NetworkTransport } from './transport'

vi.mock('../config/settings', () => ({
  getSetting: () => null,
  getSettingSource: () => 'None',
  injectProxyEnv: () => {},
}))
vi.mock('node:dns/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:dns/promises')>()
  return {
    ...original,
    lookup: (host: string) =>
      host === 'missing.test'
        ? Promise.reject(Object.assign(new Error('DNS lookup failed for missing.test'), { code: 'ENOTFOUND' }))
        : original.lookup(host === 'origin.test' ? '127.0.0.1' : host),
  }
})

let ca: string
let originPort: number
let proxyPort: number
let refusedPort: number
let origin: https.Server
let proxy: http.Server
const sockets = new Set<net.Socket>()
function listen(server: net.Server): Promise<number> {
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port)),
  )
}
beforeAll(async () => {
  x509.cryptoProvider.set(webcrypto as unknown as Crypto)
  const alg = {
    name: 'RSASSA-PKCS1-v1_5',
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: 'SHA-256',
  }
  const keys = (await webcrypto.subtle.generateKey(alg, true, ['sign', 'verify'])) as CryptoKeyPair
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: '01',
    name: 'CN=Network Test CA',
    keys,
    signingAlgorithm: alg,
    notBefore: new Date(Date.now() - 86400000),
    notAfter: new Date(Date.now() + 86400000),
    extensions: [
      new x509.BasicConstraintsExtension(true, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.digitalSignature, true),
    ],
  })
  ca = cert.toString('pem')
  const pkcs8 = Buffer.from(await webcrypto.subtle.exportKey('pkcs8', keys.privateKey)).toString('base64')
  const keyPem = `-----BEGIN PRIVATE KEY-----\n${pkcs8}\n-----END PRIVATE KEY-----\n`
  const leaf = await mintLeafCert('origin.test', { certPem: ca, keyPem, certPath: '', keyPath: '' })
  origin = https.createServer({ cert: leaf.certPem, key: leaf.keyPem }, (req, res) => {
    if (req.url === '/stall') return
    res.writeHead(Number(req.url?.slice(1)) || 200).end()
  })
  originPort = await listen(origin)
  proxy = http.createServer()
  proxy.on('connect', (req, socket: net.Socket, head) => {
    if (req.headers['proxy-authorization'] !== `Basic ${Buffer.from('user:private-password').toString('base64')}`) {
      socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n')
      return
    }
    const upstream = net.connect(Number(req.url?.split(':').at(-1)), '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      upstream.write(head)
      upstream.pipe(socket).pipe(upstream)
    })
    sockets.add(upstream)
    upstream.on('close', () => sockets.delete(upstream))
    upstream.on('error', () => socket.destroy())
    socket.on('close', () => upstream.destroy())
  })
  proxyPort = await listen(proxy)
  const closed = net.createServer()
  refusedPort = await listen(closed)
  await new Promise<void>((resolve) => closed.close(() => resolve()))
}, 30000)
afterAll(async () => {
  for (const socket of sockets) socket.destroy()
  await Promise.all([origin, proxy].map((server) => new Promise<void>((resolve) => server.close(() => resolve()))))
})
const route = (proxied: boolean, trusted = true): NetworkTransport => ({
  proxy: proxied ? `http://user:private-password@127.0.0.1:${proxyPort}` : undefined,
  source: 'Test',
  noProxy: '',
  tlsVerify: true,
  tlsOptions: () => ({ rejectUnauthorized: true, ca: trusted ? ca : [] }),
})
const address = (path = '') => `https://origin.test:${originPort}/${path}`

describe.each([false, true])('network outcome classes, proxy=%s', (proxied) => {
  it.each([200, 301, 401, 403, 429, 500])('treats HTTP %s as reachable', async (status) => {
    const result = await probeAddress(address(String(status)), route(proxied))
    expect(result).toMatchObject({
      reachable: true,
      stage: 'HTTP',
      status,
      code: null,
      error: null,
      tcp: true,
      tls: true,
    })
    expect(result.certificate).toMatchObject({ subject: 'origin.test', authorized: true })
    expect(result.elapsedMs).toBeGreaterThanOrEqual(0)
    expect(result.checkedAt).toMatch(/^\d{4}-/)
    expect(result.dns).toContain(proxied ? 'delegated' : 'Origin resolved')
  })
  it('reports DNS code and text separately', async () => {
    const transport = route(proxied)
    if (proxied) transport.proxy = 'http://missing.test:443'
    const result = await probeAddress(proxied ? address() : 'https://missing.test/', transport)
    expect(result).toMatchObject({
      reachable: false,
      stage: 'DNS',
      code: 'ENOTFOUND',
      error: 'DNS lookup failed for missing.test',
      tcp: false,
    })
  })
  it('reports refused TCP connections', async () => {
    const transport = route(proxied)
    if (proxied) transport.proxy = `http://127.0.0.1:${refusedPort}`
    const result = await probeAddress(proxied ? address() : `https://origin.test:${refusedPort}`, transport)
    expect(result).toMatchObject({ reachable: false, stage: 'TCP', code: 'ECONNREFUSED' })
  })
  it('reports an untrusted certificate and retains its details', async () => {
    const result = await probeAddress(address(), route(proxied, false))
    expect(result).toMatchObject({ reachable: false, stage: 'TLS', tcp: true, tls: false })
    expect(result.code).toMatch(/CERT|VERIFY/)
    expect(result.certificate?.authorized).toBe(false)
    expect(result.error).toBeTruthy()
  })
  it('honors disabled TLS verification while showing the certificate error', async () => {
    const transport = route(proxied, false)
    transport.tlsOptions = () => ({ rejectUnauthorized: false })
    const result = await probeAddress(address(), transport)
    expect(result.reachable).toBe(true)
    expect(result.certificate?.authorized).toBe(false)
    expect(result.certificate?.error).toBeTruthy()
  })
  it('bounds a stalled HTTP response', async () => {
    const result = await probeAddress(address('stall'), route(proxied), undefined, 150)
    expect(result).toMatchObject({ reachable: false, stage: 'HTTP', code: 'ETIMEDOUT' })
    expect(result.elapsedMs).toBeLessThan(1500)
  })
})
it('reports proxy HTTP failure without mistaking it for an origin response', async () => {
  const transport = route(true)
  transport.proxy = `http://127.0.0.1:${proxyPort}`
  expect(await probeAddress(address(), transport)).toMatchObject({
    reachable: false,
    stage: 'HTTP',
    status: 407,
    code: '407',
    error: 'Proxy CONNECT returned 407 Proxy Authentication Required',
  })
})
it('bypasses the proxy only for matching NO_PROXY addresses', async () => {
  const transport = route(true)
  transport.proxy = 'http://missing.test:1234'
  transport.noProxy = '.test'
  expect(publicRoute(transport, new URL(address()))).toMatchObject({
    enabled: true,
    applies: false,
    address: 'missing.test:1234',
  })
  expect((await probeAddress(address(), transport)).reachable).toBe(true)
})
it('removes credentials, query values and authorization from errors and public routes', () => {
  const transport = route(true)
  expect(publicRoute(transport).address).toBe(`127.0.0.1:${proxyPort}`)
  const result = sanitizeNetworkError(
    'https://user:private-password@proxy.test/?token=private-password Authorization: Bearer confidential',
    transport.proxy,
  )
  expect(result).not.toMatch(/private-password|confidential|Bearer|token=/)
})
