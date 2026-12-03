import { expect, it } from 'vitest'
import { networkRowsByPriority, type NetworkRow, type NetworkRoute } from './network-check'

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
