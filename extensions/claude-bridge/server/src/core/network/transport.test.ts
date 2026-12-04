import { afterEach, expect, it, vi } from 'vitest'
import {
  antigravityTransport,
  bridgeTransport,
  claudeTransport,
  claudeUpstreamProxy,
  codexTransport,
  effectiveProxy,
  publicRoute,
} from './transport'

const settings = vi.hoisted(() => new Map<string, string>())
vi.mock('../proxy/streaming-settings', () => ({ DEFAULT_STREAMING_SETTINGS: { enabled: false } }))
vi.mock('../config/settings', () => ({
  getSetting: (key: string) => settings.get(key) || '',
  getSettingSource: () => 'Dashboard setting',
  injectProxyEnv: (env: Record<string, string>) => {
    for (const [key, variable] of [
      ['httpsProxy', 'HTTPS_PROXY'],
      ['httpProxy', 'HTTP_PROXY'],
      ['caCert', 'NODE_EXTRA_CA_CERTS'],
    ]) {
      const value = settings.get(key!)
      if (value) env[variable!] = value
    }
  },
}))
afterEach(() => {
  settings.clear()
  vi.unstubAllEnvs()
})

function clearProxyEnv() {
  for (const key of [
    'HTTPS_PROXY',
    'https_proxy',
    'HTTP_PROXY',
    'http_proxy',
    'ALL_PROXY',
    'all_proxy',
    'NO_PROXY',
    'no_proxy',
  ])
    vi.stubEnv(key, '')
}
it('uses the CLI proxy environment and honors its bypass list outside streaming mode', async () => {
  clearProxyEnv()
  settings.set('httpsProxy', 'http://user:password@dashboard.test:8080')
  vi.stubEnv('HTTPS_PROXY', 'http://inherited.test:8081')
  vi.stubEnv('NO_PROXY', '*')
  expect(claudeUpstreamProxy()).toBe(settings.get('httpsProxy'))
  const route = await claudeTransport()
  expect(effectiveProxy(route, new URL('https://api.anthropic.com'))).toBeUndefined()
  expect(publicRoute(route)).toMatchObject({ address: 'dashboard.test:8080', source: 'Dashboard setting' })
  expect(publicRoute(route, new URL('https://api.anthropic.com')).chain).toBe('CLI → direct (NO_PROXY bypass)')
  expect(JSON.stringify(publicRoute(route))).not.toMatch(/user:password|password/)
})
it('preserves Codex ALL_PROXY and the inherited bypass list, without applying it to other drivers', async () => {
  clearProxyEnv()
  vi.stubEnv('ALL_PROXY', 'http://codex.test:8080')
  vi.stubEnv('NO_PROXY', 'api.openai.com')
  const codex = codexTransport()
  expect(codex.proxy).toBe('http://codex.test:8080')
  expect(codex.source).toBe('Environment: ALL_PROXY')
  expect(effectiveProxy(codex, new URL('https://api.openai.com'))).toBeUndefined()
  expect(effectiveProxy(codex, new URL('https://chatgpt.com'))).toBe(codex.proxy)
  expect(antigravityTransport().proxy).toBeFalsy()
  expect((await claudeTransport()).proxy).toBeFalsy()
})
it('keeps CLI verification enabled when Bridge outbound verification is disabled', async () => {
  clearProxyEnv()
  vi.stubEnv('BRIDGE_TLS_VERIFY', '0')
  settings.set('httpsProxy', 'https://proxy.test:8443')
  expect(codexTransport().tlsVerify).toBe(true)
  expect(antigravityTransport().tlsVerify).toBe(true)
  expect((await claudeTransport()).tlsOptions().rejectUnauthorized).toBe(true)
  expect(bridgeTransport().tlsOptions().rejectUnauthorized).toBe(false)
  expect(codexTransport().tlsOptions().rejectUnauthorized).toBe(true)
})
it('uses Claude TLS strictness independently of Bridge and the native CLIs', async () => {
  clearProxyEnv()
  vi.stubEnv('BRIDGE_TLS_VERIFY', '1')
  vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0')
  expect((await claudeTransport()).tlsOptions().rejectUnauthorized).toBe(false)
  expect(codexTransport().tlsOptions().rejectUnauthorized).toBe(true)
  expect(antigravityTransport().tlsOptions().rejectUnauthorized).toBe(true)
})
it('reports malformed proxy configuration without exposing its contents', () => {
  clearProxyEnv()
  vi.stubEnv('HTTPS_PROXY', 'invalid secret')
  expect(publicRoute(codexTransport())).toMatchObject({ enabled: true, address: 'Invalid proxy address' })
})
