import { expect, it } from 'vitest'
import {
  networkRowsByPriority,
  networkAddressLabel,
  networkRowsByHost,
  networkProxyLabel,
  networkErrorDetail,
  parseCustomAddress,
  type NetworkRow,
  type NetworkRoute,
} from './network-check'

const route: NetworkRoute = {
  enabled: true,
  address: 'proxy.example:8080',
  source: 'Dashboard setting: httpsProxy',
  applies: true,
  tlsVerify: true,
}

function row(id: string, required: boolean, reachable?: boolean): NetworkRow {
  return {
    id,
    url: `https://${id}.example/`,
    purpose: 'Test endpoint',
    required,
    actor: 'server',
    method: 'GET',
    expectedStatuses: [401],
    route,
    state: reachable === undefined ? 'idle' : 'done',
    result:
      reachable === undefined
        ? null
        : {
            reachable,
            stage: 'HTTP',
            code: reachable ? null : 'ETIMEDOUT',
            error: reachable ? null : 'Address deadline exceeded',
            status: reachable ? 200 : null,
            elapsedMs: 5,
            checkedAt: '2026-12-03T00:00:00Z',
            dns: 'Origin resolved',
            tcp: true,
            tls: true,
            certificate: null,
          },
  }
}

it('puts failed required addresses before optional addresses without mutating registry order', () => {
  const rows = [
    row('optional-failed', false, false),
    row('required-ok', true, true),
    row('required-failed-a', true, false),
    row('optional-unchecked', false),
    row('required-failed-b', true, false),
    row('required-unchecked', true),
  ]
  expect(networkRowsByPriority(rows).map((item) => item.id)).toEqual([
    'required-failed-a',
    'required-failed-b',
    'required-ok',
    'required-unchecked',
    'optional-failed',
    'optional-unchecked',
  ])
  expect(rows[0]!.id).toBe('optional-failed')
})

it('distinguishes visible and accessible device authorization operations', () => {
  const labels = ['Sign-in code', 'Token polling', 'Token exchange'].map((displayLabel) =>
    networkAddressLabel({ ...row('auth', true), url: 'https://auth.openai.com/oauth/token', displayLabel }),
  )
  expect(new Set(labels).size).toBe(3)
  expect(labels).toEqual([
    'auth.openai.com · Sign-in code',
    'auth.openai.com · Token polling',
    'auth.openai.com · Token exchange',
  ])
})
it('derives unchecked, running and completed headings from the run state', () => {
  const snapshot = { id: null, running: false, currentProxy: route }
  expect(networkProxyLabel(snapshot)).toBe('Not checked')
  expect(networkProxyLabel({ ...snapshot, running: true })).toBe('Checking routes…')
  const completed = { ...snapshot, id: 'completed' }
  expect(networkProxyLabel(completed)).toBe('On proxy.example:8080')
  expect(networkProxyLabel({ ...completed, running: true })).toBe('Checking routes…')
  expect(networkProxyLabel({ ...completed, currentProxy: { ...route, enabled: false, applies: false } })).toBe(
    'Direct connection',
  )
  expect(networkProxyLabel({ ...completed, currentProxy: { ...route, mixed: true } })).toBe(
    'Mixed: direct and proxy proxy.example:8080',
  )
})
it.each(['HTTP_BODY_LIMIT', 'ECONNRESET', 'ETIMEDOUT'])('includes HTTP status in a failed-body tooltip: %s', (code) => {
  expect(networkErrorDetail({ ...row('auth', true, false).result!, status: 401, code })).toContain('HTTP 401')
})

it('shows one line per host and keeps every operation of that host', () => {
  const rows = ['usercode', 'token', 'oauth'].map((id) => ({ ...row(id, true), url: `https://auth.openai.com/${id}` }))
  const other = { ...row('models', true), url: 'https://chatgpt.com/backend-api/codex/models' }
  expect(
    networkRowsByHost([rows[0]!, other, rows[1]!, rows[2]!]).map((entry) => [entry.host, entry.rows.length]),
  ).toEqual([
    ['auth.openai.com', 3],
    ['chatgpt.com', 1],
  ])
})

it('reads a typed address as host, host:port or an http(s) URL and refuses anything else', () => {
  expect(parseCustomAddress('example.com')).toEqual({ url: 'https://example.com/' })
  expect(parseCustomAddress('  proxy.corp:8443 ')).toEqual({ url: 'https://proxy.corp:8443/' })
  expect(parseCustomAddress('http://intranet.local:8080/health?x=1#frag')).toEqual({
    url: 'http://intranet.local:8080/health?x=1',
  })
  expect(parseCustomAddress('HTTPS://Example.COM/path')).toEqual({ url: 'https://example.com/path' })
  expect(parseCustomAddress('[::1]:9000')).toEqual({ url: 'https://[::1]:9000/' })
  for (const bad of [
    '',
    '   ',
    'ftp://example.com',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'mailto:a@b.c',
    'exa mple.com',
    'https://user:pass@example.com/',
    'https://',
  ])
    expect(parseCustomAddress(bad)).toHaveProperty('error')
})
