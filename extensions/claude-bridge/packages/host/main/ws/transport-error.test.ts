import { expect, it } from 'vitest'
import { normalizeConnectionTransition } from '../../incident-diagnostics'
import { socketError } from '@kamin/bridge-client/session/transport-failure'

it.each([
  ['ECONNREFUSED', 'refused'], ['ECONNRESET', 'reset'], ['ENOTFOUND', 'dns'],
  ['ETIMEDOUT', 'timeout'], ['EHOSTUNREACH', 'unreachable'], ['EPERM', 'denied'],
  ['ERR_TLS_CERT_ALTNAME_INVALID', 'tls'], ['ERR_INVALID_URL', 'address'], ['__proto__', 'network'],
])('classifies %s without exposing the endpoint', (code, expected) => {
  const state = socketError({ code, message: 'ws://secret@private:3462' })
  const record = normalizeConnectionTransition('tab', state)
  expect(record.transportFailure).toBe(expected)
  expect(JSON.stringify([record, state])).not.toMatch(/secret|private|3462/)
})

it('distinguishes protocol failures and discards untrusted diagnostics', () => {
  expect(socketError(new Error('Opening handshake has timed out')).transportFailure).toBe('timeout')
  expect(socketError(new Error('Unexpected server response: 403')).transportFailure).toBe('denied')
  expect(socketError(new Error('Unexpected server response: 502')).transportFailure).toBe('upgrade')
  expect(normalizeConnectionTransition('tab', { transportFailure: 'secret' }).transportFailure).toBeUndefined()
})
