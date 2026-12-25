import 'reflect-metadata'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { webcrypto } from 'node:crypto'
import * as x509 from '@peculiar/x509'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { networkErrorDetail, type NetworkEndpoint } from '../../shared/network-check'
import { mintLeafCert } from '../proxy/leaf-cert'
import { probeAddress, sanitizeNetworkError } from './probe'
import { publicRoute, type NetworkTransport } from './transport'

const fixture = vi.hoisted(() => ({ origin: '', proxy: '' }))
vi.mock('../config/settings', () => ({
  getSetting: (key: string) => (key === 'httpsProxy' ? fixture.proxy || null : null),
  getSettingSource: () => 'None',
  injectProxyEnv: () => {},
}))
// The engine card and console probe an engine's host through Bridge's upstream route.
vi.mock('../engine/engines', () => ({
  ADMIN_ENGINES: ['claude', 'codex', 'antigravity'].map((id) => ({
    id,
    network: {
      endpoints: async () => [
        {
          url: fixture.origin,
          actor: 'server',
          purpose: 'Test',
          required: true,
          method: 'GET',
          expectedStatuses: [200],
        },
      ],
    },
  })),
}))
const dnsState = vi.hoisted(() => ({ multi: false, duplicate: false }))
let requests = 0
let denial = ''
afterEach(() => {
  dnsState.multi = false
  dnsState.duplicate = false
  requests = 0
  denial = ''
})
vi.mock('node:dns/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:dns/promises')>()
  return {
    ...original,
    lookup: (host: string, options: { all: true }) =>
      host === 'missing.test'
        ? Promise.reject(Object.assign(new Error('DNS lookup failed for missing.test'), { code: 'ENOTFOUND' }))
        : host === 'origin.test' && dnsState.multi
          ? Promise.resolve([
              { address: dnsState.duplicate ? '127.0.0.1' : '127.0.0.2', family: 4 },
              { address: '127.0.0.1', family: 4 },
            ])
          : original.lookup(host === 'origin.test' ? '127.0.0.1' : host, options),
  }
})

let received: { method?: string; url?: string; headers: http.IncomingHttpHeaders }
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
    received = { method: req.method, url: req.url, headers: req.headers }
    requests++
    if (req.url === '/stall') return
    if (req.url === '/truncated' || req.url === '/body-stall') {
      res.writeHead(401, { 'content-type': 'application/json', 'content-length': 1000 })
      res.write('{"error":')
      if (req.url === '/truncated') setTimeout(() => res.destroy(), 10)
      return
    }
    if (req.url === '/oversized') {
      res.writeHead(401, { 'content-type': 'application/json' }).end('x'.repeat(65537))
      return
    }
    if (req.url === '/chunked') {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.write('{"error":')
      res.end('{"type":"test_service"}}')
      return
    }
    res
      .writeHead(Number(req.url?.slice(1)) || 200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ error: { type: 'test_service', message: 'Service refused; Bearer private-token' } }))
  })
  originPort = await listen(origin)
  proxy = http.createServer()
  proxy.on('connect', (req, socket: net.Socket, head) => {
    if (req.headers['proxy-authorization'] !== `Basic ${Buffer.from('user:private-password').toString('base64')}`) {
      socket.end(denial || 'HTTP/1.1 407 Proxy Authentication Required\r\n\r\n')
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
const target = (url: string): NetworkEndpoint => ({
  url,
  actor: 'server',
  purpose: 'Test service',
  required: true,
  method: 'GET',
  expectedStatuses: [200, 401],
  responseChecks: [{ path: 'error.type', value: 'test_service' }],
})
const check = (url: string, transport: NetworkTransport, signal?: AbortSignal, timeout?: number) =>
  probeAddress(target(url), transport, signal, timeout)

describe.each([false, true])('network outcome classes, proxy=%s', (proxied) => {
  it.each([200, 301, 401, 403, 429, 500])('accepts only contracted service responses: HTTP %s', async (status) => {
    const result = await check(address(String(status)), route(proxied))
    expect(result).toMatchObject({
      reachable: [200, 401].includes(status),
      stage: 'HTTP',
      status,
      code: [200, 401].includes(status) ? null : 'HTTP_UNEXPECTED_STATUS',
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
    const result = await check(proxied ? address() : 'https://missing.test/', transport)
    expect(result).toMatchObject({
      reachable: false,
      stage: proxied ? 'Proxy DNS' : 'DNS',
      code: 'ENOTFOUND',
      error: 'DNS lookup failed for missing.test',
      tcp: false,
    })
  })
  it('reports refused TCP connections', async () => {
    const transport = route(proxied)
    if (proxied) transport.proxy = `http://127.0.0.1:${refusedPort}`
    const result = await check(proxied ? address() : `https://origin.test:${refusedPort}`, transport)
    expect(result).toMatchObject({ reachable: false, stage: proxied ? 'Proxy TCP' : 'TCP', code: 'ECONNREFUSED' })
  })
  it('reports an untrusted certificate and retains its details', async () => {
    const result = await check(address(), route(proxied, false))
    expect(result).toMatchObject({ reachable: false, stage: 'TLS', tcp: true, tls: false })
    expect(result.code).toMatch(/CERT|VERIFY/)
    expect(result.certificate?.authorized).toBe(false)
    // The row names the re-signing CA and where to upload it, not a raw x509 line.
    expect(result.error).toBe(
      'The proxy re-signs TLS with "Network Test CA" (certificate for "origin.test"); upload its root certificate in Settings → Network / Proxy → CA Certificate.',
    )
  })
  it('honors disabled TLS verification while showing the certificate error', async () => {
    const transport = route(proxied, false)
    transport.tlsOptions = () => ({ rejectUnauthorized: false })
    const result = await check(address(), transport)
    expect(result.reachable).toBe(true)
    expect(result.certificate?.authorized).toBe(false)
    expect(result.certificate?.error).toBeTruthy()
  })
  it('bounds a stalled HTTP response', async () => {
    const result = await check(address('stall'), route(proxied), undefined, 150)
    expect(result).toMatchObject({ reachable: false, stage: 'HTTP', code: 'ETIMEDOUT' })
    expect(result.elapsedMs).toBeLessThan(1500)
  })
  it('sends bodyless GET without Content-Length and requests an uncompressed response', async () => {
    expect((await check(address('401'), route(proxied))).reachable).toBe(true)
    expect(received.headers['content-length']).toBeUndefined()
    expect(received.headers['accept-encoding']).toBe('identity')
  })
  it.each(['truncated', 'body-stall', 'oversized'])(
    'retains status in the tooltip after a body failure: %s',
    async (path) => {
      const result = await check(address(path), route(proxied), undefined, 200)
      expect(result).toMatchObject({ reachable: false, stage: 'HTTP', status: 401 })
      expect(networkErrorDetail(result)).toContain('HTTP 401')
      expect(result.code).toBe(
        path === 'oversized' ? 'HTTP_BODY_LIMIT' : path === 'body-stall' ? 'ETIMEDOUT' : 'ECONNRESET',
      )
    },
  )
  it('parses chunked vendor JSON', async () => {
    expect(await check(address('chunked'), route(proxied))).toMatchObject({ reachable: true, status: 401 })
  })
  it('bounds response bodies while retaining the HTTP status', async () => {
    expect(await check(address('oversized'), route(proxied))).toMatchObject({
      reachable: false,
      stage: 'HTTP',
      status: 401,
      code: 'HTTP_BODY_LIMIT',
    })
  })
})
it('reports proxy HTTP failure without mistaking it for an origin response', async () => {
  const transport = route(true)
  transport.proxy = `http://127.0.0.1:${proxyPort}`
  expect(await check(address(), transport)).toMatchObject({
    reachable: false,
    stage: 'Proxy CONNECT',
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
  expect((await check(address(), transport)).reachable).toBe(true)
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
it.each([false, true])('tries every DNS address before failing, proxy=%s', async (proxied) => {
  dnsState.multi = true
  const transport = route(proxied)
  if (proxied) transport.proxy = transport.proxy!.replace('127.0.0.1', 'origin.test')
  expect((await check(address(), transport)).reachable).toBe(true)
})
it('reports malformed proxy configuration before DNS without echoing it', async () => {
  expect(await check(address(), { ...route(false), proxy: 'invalid secret' })).toMatchObject({
    reachable: false,
    stage: 'Configuration',
    code: 'EPROXYCONFIG',
    error: 'Invalid proxy configuration',
  })
})
it('names proxy TLS separately from origin TLS', async () => {
  expect(await check(address(), { ...route(false), proxy: 'https://127.0.0.1:' + originPort })).toMatchObject({
    reachable: false,
    stage: 'Proxy TLS',
    status: null,
  })
})
it('rejects a certificate for another host even when its CA is trusted', async () => {
  expect(await check(address().replace('origin.test', '127.0.0.1'), route(false))).toMatchObject({
    reachable: false,
    stage: 'TLS',
    certificate: { authorized: false },
  })
})
it('uses the registry operation without engine credentials', async () => {
  const endpoint = { ...target(address('401')), method: 'POST' as const, body: '{}' }
  expect((await probeAddress(endpoint, route(true))).reachable).toBe(true)
  expect(received).toMatchObject({ method: 'POST', url: '/401' })
  expect(received.headers['content-length']).toBe('2')
  expect(received.headers['accept-encoding']).toBe('identity')
  expect(received.headers.authorization).toBeUndefined()
  expect(received.headers.cookie).toBeUndefined()
  expect(received.headers['proxy-authorization']).toBeUndefined()
  expect(received.headers['anthropic-version']).toBeUndefined()
})
it.each([false, true])('does not retry other IPs after an HTTP denial, proxy=%s', async (proxied) => {
  dnsState.multi = true
  dnsState.duplicate = true
  const transport = route(proxied)
  if (proxied) transport.proxy = transport.proxy!.replace('127.0.0.1', 'origin.test')
  const result = await check(address('403'), transport)
  expect(requests).toBe(1)
  expect(result.error).toContain('Service refused')
  expect(result.error).not.toContain('private-token')
})
it('rejects an expected status without the endpoint vendor evidence', async () => {
  const endpoint = { ...target(address('401')), responseChecks: [{ path: 'error.type', value: 'other_vendor' }] }
  expect(await probeAddress(endpoint, route(false))).toMatchObject({
    reachable: false,
    status: 401,
    code: 'HTTP_SERVICE_MISMATCH',
  })
})

it.each(['length', 'chunked', 'close'])('shows a sanitized CONNECT denial body, framing=%s', async (framing) => {
  const body = 'Upstream connection refused; Bearer private-token'
  const headers =
    framing === 'length'
      ? `Content-Length: ${Buffer.byteLength(body)}\r\n`
      : framing === 'chunked'
        ? 'Transfer-Encoding: chunked\r\n'
        : ''
  const payload = framing === 'chunked' ? `${Buffer.byteLength(body).toString(16)}\r\n${body}\r\n0\r\n\r\n` : body
  denial = `HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain\r\n${headers}\r\n${payload}`
  const result = await check(address(), { ...route(true), proxy: `http://127.0.0.1:${proxyPort}` })
  expect(result).toMatchObject({ reachable: false, stage: 'Proxy CONNECT', status: 502, code: '502' })
  expect(result.error).toContain('Upstream connection refused')
  expect(result.error).not.toContain('private-token')
  expect(networkErrorDetail(result)).toContain('HTTP 502')
})
it('retains the readable reason from a Squid ERR_ACCESS_DENIED CONNECT page', async () => {
  const body =
    '<!DOCTYPE html><html><head><title>ERROR: The requested URL could not be retrieved</title></head><body><p>The following error was encountered:</p><div id="error"><p><b>Access Denied.</b> ERR_ACCESS_DENIED</p></div><script>private-script</script></body></html>'
  denial = `HTTP/1.1 403 Forbidden\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`
  const result = await check(address(), { ...route(true), proxy: `http://127.0.0.1:${proxyPort}` })
  expect(result).toMatchObject({ reachable: false, stage: 'Proxy CONNECT', status: 403, code: '403' })
  expect(result.error).toContain('Access Denied. ERR_ACCESS_DENIED')
  expect(result.error).not.toMatch(/<|private-script/)
  expect(networkErrorDetail(result)).toContain('HTTP 403')
})
it.each([
  [false, true, true],
  [true, true, true],
  [false, false, true],
  [true, false, false],
])(
  'confirms a service by its reply or by a verified certificate, generic=%s verified=%s',
  async (genericResponse, verified, serviceConfirmed) => {
    const transport = verified
      ? route(false)
      : { ...route(false), tlsVerify: false, tlsOptions: () => ({ rejectUnauthorized: false, ca: [] }) }
    expect(await probeAddress({ ...target(address('401')), genericResponse }, transport)).toMatchObject({
      reachable: true,
      serviceConfirmed,
      status: 401,
    })
  },
)

describe('an engine reporting an untrusted chain (console, engine card)', () => {
  it.each([
    ['codex', 'Error: invalid peer certificate: UnknownIssuer'],
    ['claude', 'API Error: unable to get local issuer certificate'],
    [
      'antigravity',
      'Post "https://oauth2.googleapis.com/token": tls: failed to verify certificate: x509: certificate signed by unknown authority',
    ],
  ])('%s: names the issuer the corporate proxy presents', async (engine, message) => {
    fixture.origin = address()
    fixture.proxy = `http://user:private-password@127.0.0.1:${proxyPort}`
    const { trustCause } = await import('./trust-cause')
    expect(await trustCause(engine, message)).toBe(
      'The proxy re-signs TLS with "Network Test CA" (certificate for "origin.test"); upload its root certificate in Settings → Network / Proxy → CA Certificate.',
    )
  })
  it('takes the issuer Go names and leaves other errors alone', async () => {
    const { trustCause } = await import('./trust-cause')
    expect(
      await trustCause(
        'antigravity',
        'x509: certificate signed by unknown authority (possibly because of "crypto/rsa: verification error" while trying to verify candidate authority certificate "Corp Root")',
      ),
    ).toMatch(/^The proxy re-signs TLS with "Corp Root";/)
    expect(await trustCause('codex', 'connection refused')).toBeNull()
  })
})
