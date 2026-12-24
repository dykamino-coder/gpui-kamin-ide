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
    'AGY_LLM_GATEWAY_PROXY_URL',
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
it('honors ALL_PROXY for Codex and Antigravity and the inherited bypass list', async () => {
  clearProxyEnv()
  vi.stubEnv('ALL_PROXY', 'http://codex.test:8080')
  vi.stubEnv('NO_PROXY', 'api.openai.com')
  const codex = codexTransport()
  expect(codex.proxy).toBe('http://codex.test:8080')
  expect(codex.source).toBe('Environment: ALL_PROXY')
  expect(effectiveProxy(codex, new URL('https://api.openai.com'))).toBeUndefined()
  expect(effectiveProxy(codex, new URL('https://chatgpt.com'))).toBe(codex.proxy)
  expect(antigravityTransport().proxy).toBe(codex.proxy)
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
it('explains a direct Antigravity route when only HTTP_PROXY is configured', () => {
  clearProxyEnv()
  expect(publicRoute(antigravityTransport()).chain).toBeUndefined()
  for (const key of ['HTTP_PROXY', 'http_proxy']) {
    vi.stubEnv(key, 'http://user:password@private.test:8080')
    const route = publicRoute(antigravityTransport())
    expect(route).toMatchObject({ enabled: false, applies: false, address: null })
    expect(route.chain).toContain('HTTPS_PROXY is unset')
    expect(JSON.stringify(route)).not.toMatch(/password|private\.test/)
    vi.stubEnv(key, '')
  }
  settings.set('httpProxy', 'http://http.test:8080')
  expect(publicRoute(antigravityTransport()).chain).toContain('HTTPS_PROXY is unset')
  vi.stubEnv('https_proxy', 'http://secure.test:8080')
  expect(publicRoute(antigravityTransport())).toMatchObject({ applies: true, chain: undefined })
  vi.stubEnv('https_proxy', '')
  settings.set('httpsProxy', 'http://dashboard.test:8080')
  const url = new URL('https://daily-cloudcode-pa.googleapis.com')
  expect(publicRoute(antigravityTransport(), url)).toMatchObject({ address: 'dashboard.test:8080', applies: true })
  vi.stubEnv('NO_PROXY', 'googleapis.com')
  expect(publicRoute(antigravityTransport(), url).chain).toContain('NO_PROXY bypass')
})
it('matches agy 1.5.30 CONNECT destinations when several proxy variables are set', () => {
  clearProxyEnv()
  const keys = ['ALL_PROXY', 'all_proxy', 'HTTPS_PROXY', 'https_proxy', 'AGY_LLM_GATEWAY_PROXY_URL']
  for (const [index, key] of keys.entries()) {
    const address = 'http://user:password@proxy.test:' + (8000 + index)
    vi.stubEnv(key, address)
    expect(antigravityTransport().proxy).toBe(address)
  }
  settings.set('httpsProxy', 'http://dashboard.test:8080')
  const route = publicRoute(antigravityTransport())
  expect(route.source).toBe('Environment: AGY_LLM_GATEWAY_PROXY_URL')
  expect(JSON.stringify(route)).not.toContain('password')
})
