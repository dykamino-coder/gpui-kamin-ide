import { expect, it } from 'vitest'
import {
  networkRowsByPriority,
  networkAddressLabel,
  networkProxyLabel,
  networkErrorDetail,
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
it('names actual direct, mixed, proxy and pending routes', () => {
  expect(networkProxyLabel({ ...route, enabled: false, applies: false })).toBe('Direct connection')
  expect(networkProxyLabel({ ...route, mixed: true })).toBe('Mixed: direct and proxy proxy.example:8080')
  expect(networkProxyLabel(route)).toBe('On proxy.example:8080')
  expect(networkProxyLabel({ ...route, pending: true })).toBe('Checking routes…')
})
it.each(['HTTP_BODY_LIMIT', 'ECONNRESET', 'ETIMEDOUT'])('includes HTTP status in a failed-body tooltip: %s', (code) => {
  expect(networkErrorDetail({ ...row('auth', true, false).result!, status: 401, code })).toContain('HTTP 401')
})
