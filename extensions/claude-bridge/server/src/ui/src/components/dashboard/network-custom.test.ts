import { expect, it } from 'vitest'
import type { NetworkCustomSnapshot } from '../../../../shared/network-check'
import {
  CUSTOM_ADDRESS_KEY,
  customInputError,
  customRefusal,
  customView,
  saveCustomAddress,
  savedCustomAddress,
} from './network-custom'

const snapshot = (running: boolean, done: number): NetworkCustomSnapshot => ({
  id: 'run',
  running,
  startedAt: '2026-12-18T00:00:00Z',
  finishedAt: running ? null : '2026-12-18T00:00:01Z',
  address: 'https://example.com/',
  currentProxy: { enabled: false, address: null, source: 'None', applies: false, tlsVerify: true },
  groups: [
    {
      id: 'custom',
      name: 'Custom address',
      icon: null,
      route: { enabled: false, address: null, source: 'None', applies: false, tlsVerify: true },
      rows: ['claude', 'codex', 'antigravity', 'bridge'].map((id, i) => ({
        id: `custom-${id}`,
        url: 'https://example.com/',
        purpose: `${id} route`,
        required: false,
        actor: 'server' as const,
        method: 'GET' as const,
        expectedStatuses: [],
        anyResponse: true,
        route: { enabled: false, address: null, source: 'None', applies: false, tlsVerify: true },
        state: i < done ? ('done' as const) : ('running' as const),
        result: null,
      })),
    },
  ],
})

it('shows every state of the address input', () => {
  const base = { invalid: '', failed: '', snapshot: null }
  expect(customView(base)).toEqual({ kind: 'empty' })
  expect(customView({ ...base, snapshot: { ...snapshot(false, 0), id: null, groups: [] } })).toEqual({ kind: 'empty' })
  expect(customView({ ...base, invalid: 'Only http and https addresses can be checked.' })).toEqual({
    kind: 'invalid',
    message: 'Only http and https addresses can be checked.',
  })
  expect(customView({ ...base, failed: 'Unable to check the address. Try again.' }).kind).toBe('failed')
  expect(customView({ ...base, snapshot: snapshot(true, 1) })).toEqual({ kind: 'running', done: 1, total: 4 })
  expect(customView({ ...base, snapshot: snapshot(false, 4) }).kind).toBe('result')
})

it('checks the input before a request with the server rule', () => {
  expect(customInputError('example.com')).toBe('')
  expect(customInputError('ftp://example.com')).toMatch(/only http and https/i)
  expect(customInputError('   ')).toMatch(/enter a host/i)
})

it('turns a refusal into an input message and any other failure into a run failure', () => {
  expect(customRefusal({ error: 'This is not a valid address.' }, 400)).toEqual({
    invalid: 'This is not a valid address.',
  })
  expect(customRefusal({ error: 'Unable to start the address check' }, 500)).toEqual({
    failed: 'Unable to start the address check',
  })
  expect(customRefusal(null, 502)).toEqual({ failed: 'Unable to check the address (HTTP 502). Try again.' })
})

it('keeps the last typed address in the dashboard storage', () => {
  const values = new Map<string, string>()
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, v: string) => void values.set(key, v),
  }
  expect(savedCustomAddress(storage)).toBe('')
  saveCustomAddress(storage, 'proxy.corp:8443')
  expect(values.get(CUSTOM_ADDRESS_KEY)).toBe('proxy.corp:8443')
  expect(savedCustomAddress(storage)).toBe('proxy.corp:8443')
  expect(savedCustomAddress(undefined)).toBe('')
})
