import { testDirectorySync } from '../../../test-support/test-directory.mts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'
import { afterEach, expect, it, vi } from 'vitest'
import { engineNetworkEnvironment, engineTlsOptions } from './environment'
import { buildCodexEnv } from '../codex/codex-home'
import { claudeTransport } from './transport'
import { startClaudeNetworkProxy } from './claude-proxy'

const state = vi.hoisted(() => ({
  enabled: false,
  development: false,
  port: 54321,
  caCertPath: '',
  start: vi.fn(),
  stop: vi.fn(async () => {}),
}))
vi.mock('../config/settings', () => ({
  getSetting: () => '',
  getSettingSource: () => 'None',
  injectProxyEnv: () => {},
}))
vi.mock('../proxy/streaming-settings', () => ({
  DEFAULT_STREAMING_SETTINGS: {
    get enabled() {
      return state.enabled
    },
  },
}))
vi.mock('../pty/dev-cli', () => ({ devCli: () => state.development }))
vi.mock('../proxy/native-mitm', () => ({
  startNativeMitm: async (options: unknown) => {
    state.start(options)
    return { port: state.port, caCertPath: state.caCertPath, stop: state.stop }
  },
}))
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  state.enabled = false
  state.development = false
  state.start.mockClear()
  state.stop.mockClear()
})

it('shares Codex proxy bypass and extra CA preparation with the actual launch environment', () => {
  const base = { HTTPS_PROXY: 'http://proxy.test:8080', NO_PROXY: 'custom.test', NODE_EXTRA_CA_CERTS: '/custom.pem' }
  const launched = buildCodexEnv({ home: '', base })
  const checked = engineNetworkEnvironment('codex', { ...base })
  for (const key of ['HTTPS_PROXY', 'NO_PROXY', 'no_proxy', 'CODEX_CA_CERTIFICATE'])
    expect(checked[key]).toBe(launched[key])
})
it('loads Codex native roots without injecting the Node Mozilla store', () => {
  const get = vi
    .spyOn(tls, 'getCACertificates')
    .mockImplementation((type) => (type === 'system' ? ['native-root'] : ['node-root']))
  expect(engineTlsOptions('codex', {}).ca).toEqual(['native-root'])
  expect(get).toHaveBeenCalledExactlyOnceWith('system')
})
it('honors SSL_CERT_DIR native overrides and adds the configured Codex CA', () => {
  const root = testDirectorySync(path.join(os.tmpdir(), 'network-ca-'))
  try {
    const pem = tls.rootCertificates[0]!
    fs.writeFileSync(path.join(root, 'valid.pem'), pem)
    fs.writeFileSync(path.join(root, 'invalid'), 'invalid certificate')
    fs.mkdirSync(path.join(root, 'directory'))
    const extra = path.join(root, 'extra.pem')
    fs.writeFileSync(extra, tls.rootCertificates[1]!)
    const options = engineTlsOptions('codex', { SSL_CERT_DIR: root, CODEX_CA_CERTIFICATE: extra })
    expect(options.ca).toHaveLength(3)
    expect(options.ca).toContain(pem)
    expect(options.rejectUnauthorized).toBe(true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
it('keeps Claude default roots while adding its CLI CA and applies its strictness', () => {
  vi.spyOn(tls, 'getCACertificates').mockImplementation((type) =>
    type === 'default' ? ['node-root'] : ['native-root'],
  )
  expect(engineTlsOptions('claude', {}).ca).toEqual(['node-root'])
  expect(engineTlsOptions('claude', { NODE_TLS_REJECT_UNAUTHORIZED: '0' }).rejectUnauthorized).toBe(false)
  expect(engineTlsOptions('antigravity', { NODE_TLS_REJECT_UNAUTHORIZED: '0' }).rejectUnauthorized).toBe(true)
})
it('leaves launch proxy variables untouched when interception CA preparation fails', () => {
  const env = { HTTPS_PROXY: 'http://upstream.test:8080', NODE_EXTRA_CA_CERTS: '' }
  const before = { ...env }
  expect(() => engineNetworkEnvironment('claude', env, { port: 1234, caCertPath: '/missing-network-ca.pem' })).toThrow()
  expect(env).toEqual(before)
})
it('opens the same local interception route and CA environment as the Claude launcher only when checked', async () => {
  const root = testDirectorySync(path.join(os.tmpdir(), 'network-mitm-'))
  for (const key of [
    'HTTPS_PROXY',
    'https_proxy',
    'HTTP_PROXY',
    'http_proxy',
    'ALL_PROXY',
    'all_proxy',
    'NO_PROXY',
    'no_proxy',
    'NODE_EXTRA_CA_CERTS',
  ])
    vi.stubEnv(key, '')
  vi.stubEnv('BRIDGE_TLS_VERIFY', '0')
  state.caCertPath = path.join(root, 'ca.pem')
  fs.writeFileSync(state.caCertPath, tls.rootCertificates[0]!)
  state.enabled = true
  try {
    const description = await claudeTransport()
    expect(state.start).not.toHaveBeenCalled()
    const checked = await description.open!()
    const env: Record<string, string> = {}
    const launched = await startClaudeNetworkProxy(env, { ptySessionId: 'fixture', onEntryUpdate: () => {} })
    expect(checked.transport.proxy).toBe(env.HTTPS_PROXY)
    expect(checked.transport.noProxy).toBe(env.NO_PROXY)
    expect(checked.transport.tlsOptions()).toEqual(engineTlsOptions('claude', env))
    expect(checked.transport.tlsVerify).toBe(true)
    expect(checked.transport.chain).toContain('local streaming proxy → direct')
    expect(checked.transport.chain).toContain('server default; per-user streaming preferences may differ')
    expect(state.start.mock.calls[0]?.[0]).toMatchObject({ redirect: 'manual' })
    expect(env.CLAUDE_CODE_PROXY_RESOLVES_HOSTS).toBe('1')
    await checked.close()
    await launched.stop()
    expect(state.stop).toHaveBeenCalledTimes(2)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
it('bypasses streaming for development CLI with the same launch decision', async () => {
  state.enabled = true
  state.development = true
  expect((await claudeTransport()).open).toBeUndefined()
  expect((await claudeTransport()).chain).toContain('development CLI bypasses streaming')
  expect(state.start).not.toHaveBeenCalled()
})
