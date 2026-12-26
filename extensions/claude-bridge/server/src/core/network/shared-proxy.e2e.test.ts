import 'reflect-metadata'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'
import { webcrypto } from 'node:crypto'
import * as x509 from '@peculiar/x509'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mintLeafCert } from '../proxy/leaf-cert'
import { readCaFile } from '../proxy/outbound-tls'

// A corporate network in miniature: a CONNECT proxy in front of an origin whose
// certificate comes from the corporate CA — what a TLS-intercepting proxy
// presents. The corporate CA and proxy exist only in Bridge's settings; Codex's
// processes get Bridge's local proxy and trust Bridge's CA.
const HOST = 'chatgpt.fixture.test'
const settings = vi.hoisted(() => ({ values: {} as Record<string, string>, bridgeCa: {} as Record<string, string> }))
vi.mock('../config/settings', () => ({
  getSetting: (key: string) => settings.values[key] ?? '',
  getSettingSource: () => 'Settings',
  injectProxyEnv: (env: Record<string, string>) => {
    if (settings.values.httpsProxy) env.HTTPS_PROXY = settings.values.httpsProxy
    if (settings.values.caCert) env.NODE_EXTRA_CA_CERTS = settings.values.caCert
  },
}))
vi.mock('../proxy/ca-store', () => ({ getOrCreateBridgeCA: async () => settings.bridgeCa }))

vi.setConfig({ testTimeout: 30_000 })

async function privateCa(name: string) {
  ;(x509 as unknown as { cryptoProvider: { set: (p: unknown) => void } }).cryptoProvider.set(webcrypto)
  const alg = {
    name: 'RSASSA-PKCS1-v1_5',
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: 'SHA-256',
  }
  const keys = (await webcrypto.subtle.generateKey(alg, true, ['sign', 'verify'])) as CryptoKeyPair
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: '01',
    name: `CN=${name}`,
    notBefore: new Date(Date.now() - 86_400_000),
    notAfter: new Date(Date.now() + 86_400_000),
    signingAlgorithm: alg,
    keys,
    extensions: [
      new x509.BasicConstraintsExtension(true, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.digitalSignature, true),
    ],
  })
  const pkcs8 = Buffer.from(await webcrypto.subtle.exportKey('pkcs8', keys.privateKey)).toString('base64')
  return { certPem: cert.toString('pem'), keyPem: `-----BEGIN PRIVATE KEY-----\n${pkcs8}\n-----END PRIVATE KEY-----\n` }
}

const listen = (server: net.Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port)),
  )

let dir: string
let corpCaFile: string
let origin: https.Server
let corp: http.Server
let corpUrl: string
const connects: string[] = []
const upgrades: string[] = []

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-proxy-'))
  const corpCa = await privateCa('Corp Intercept CA')
  corpCaFile = path.join(dir, 'corp-ca.pem')
  fs.writeFileSync(corpCaFile, corpCa.certPem)
  const bridge = await privateCa('Bridge Local CA')
  const bridgeCertPath = path.join(dir, 'bridge-ca.pem')
  fs.writeFileSync(bridgeCertPath, bridge.certPem)
  Object.assign(settings.bridgeCa, { ...bridge, certPath: bridgeCertPath, keyPath: '' })
  const leaf = await mintLeafCert(HOST, { ...corpCa, certPath: '', keyPath: '' })
  origin = https.createServer({ cert: leaf.certPem, key: leaf.keyPem }, (req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' }).end(`origin ${req.method} ${req.url}`)
  })
  // A WebSocket endpoint in miniature: 101, then echo every byte.
  origin.on('upgrade', (req, socket) => {
    upgrades.push(`${req.url} ${req.headers.upgrade}`)
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
    socket.pipe(socket)
  })
  const originPort = await listen(origin)
  corp = http.createServer((_req, res) => res.writeHead(405).end())
  corp.on('connect', (req, socket: net.Socket, head) => {
    connects.push(req.url ?? '')
    const upstream = net.connect(originPort, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      upstream.write(head)
      upstream.pipe(socket).pipe(upstream)
    })
    upstream.on('error', () => socket.destroy())
    socket.on('error', () => upstream.destroy())
  })
  // localhost: Bridge never takes a 127.0.0.1 proxy as its upstream (it may be itself).
  corpUrl = `http://localhost:${await listen(corp)}`
  const { startSharedNetworkProxy } = await import('./shared-proxy')
  await startSharedNetworkProxy()
})

afterAll(async () => {
  const { stopSharedNetworkProxy } = await import('./shared-proxy')
  await stopSharedNetworkProxy()
  for (const server of [corp, origin]) server?.closeAllConnections()
  await Promise.all([corp, origin].map((s) => new Promise((r) => (s ? s.close(r) : r(null)))))
  fs.rmSync(dir, { recursive: true, force: true })
  delete process.env.BRIDGE_TLS_VERIFY
})

beforeEach(() => {
  settings.values = { httpsProxy: corpUrl, caCert: corpCaFile }
  process.env.BRIDGE_TLS_VERIFY = '1'
  connects.length = upgrades.length = 0
})

/** What Codex does with its environment: CONNECT through HTTPS_PROXY, then TLS
 *  that trusts the native roots plus CODEX_CA_CERTIFICATE. */
async function codexTls(env: Record<string, string | undefined>): Promise<tls.TLSSocket> {
  const proxy = new URL(env.HTTPS_PROXY!)
  const sock = net.connect(Number(proxy.port), proxy.hostname)
  await new Promise((resolve, reject) => sock.once('connect', resolve).once('error', reject))
  sock.write(`CONNECT ${HOST}:443 HTTP/1.1\r\nHost: ${HOST}:443\r\n\r\n`)
  const answer = await new Promise<string>((resolve) => sock.once('data', (d) => resolve(d.toString('latin1'))))
  expect(answer).toMatch(/^HTTP\/1\.1 200/)
  const secure = tls.connect({ socket: sock, servername: HOST, ca: readCaFile(env.CODEX_CA_CERTIFICATE!) })
  await new Promise((resolve, reject) => secure.once('secureConnect', resolve).once('error', reject))
  return secure
}

function readUntil(sock: tls.TLSSocket, pattern: RegExp): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = ''
    sock.on('data', (d) => {
      text += d.toString('latin1')
      if (pattern.test(text)) resolve(text)
    })
    sock.once('error', reject)
    sock.once('end', () => resolve(text))
  })
}

async function sessionEnv() {
  const { buildCodexEnv } = await import('../codex/codex-home')
  const { injectProxyEnv } = await import('../config/settings')
  return buildCodexEnv({ home: dir, base: {}, injectProxy: injectProxyEnv }) as Record<string, string>
}
async function consoleEnv() {
  const { terminalEnv } = await import('../server/terminal-env')
  return terminalEnv({}, dir)
}

describe.each([
  ['session', sessionEnv],
  ['console', consoleEnv],
])('Codex through the shared Bridge proxy (%s path)', (_name, envFor) => {
  it('gets the local proxy and Bridge CA instead of the corporate proxy', async () => {
    const env = await envFor()
    const { sharedInterception } = await import('./shared-interception')
    expect(env.HTTPS_PROXY).toBe(`http://127.0.0.1:${sharedInterception()!.port}`)
    expect(env.HTTPS_PROXY).not.toBe(corpUrl)
    expect(fs.readFileSync(env.CODEX_CA_CERTIFICATE!, 'utf8')).toContain(settings.bridgeCa.certPem!.trim())
  })

  it('opens the Responses WebSocket through the corporate proxy, trusting its CA only in Bridge', async () => {
    const sock = await codexTls(await envFor())
    sock.write(
      `GET /backend-api/codex/responses HTTP/1.1\r\nHost: ${HOST}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
        'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n',
    )
    const reply = readUntil(sock, /ping-frame/)
    sock.write('ping-frame')
    expect(await reply).toMatch(/^HTTP\/1\.1 101 Switching Protocols[\s\S]*ping-frame$/)
    sock.destroy()
    expect(connects).toContain(`${HOST}:443`)
    expect(upgrades).toEqual(['/backend-api/codex/responses websocket'])
  })

  it('sends a plain model request through the same path', async () => {
    const sock = await codexTls(await envFor())
    sock.write(`GET /backend-api/codex/models HTTP/1.1\r\nHost: ${HOST}\r\nConnection: close\r\n\r\n`)
    // Only the corporate proxy reaches the origin; Bridge may reuse its pooled tunnel.
    expect(await readUntil(sock, /origin GET/)).toMatch(/^HTTP\/1\.1 200[\s\S]*origin GET \/backend-api\/codex\/models/)
  })
})

describe('without the corporate CA in Bridge settings', () => {
  it('refuses the re-signed upstream and answers the engine with the cause', async () => {
    const env = await sessionEnv()
    settings.values = { httpsProxy: corpUrl }
    const sock = await codexTls(env)
    sock.write(
      `GET /backend-api/codex/responses HTTP/1.1\r\nHost: ${HOST}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`,
    )
    const reply = await readUntil(sock, /Bridge upstream error/)
    expect(reply).toMatch(/^HTTP\/1\.1 502/)
    expect(reply).toMatch(/certificate/i)
    expect(upgrades).toEqual([])
  })
})
