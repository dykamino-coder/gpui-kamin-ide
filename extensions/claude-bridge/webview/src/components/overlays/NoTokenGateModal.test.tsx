// @vitest-environment jsdom
// No network or token creation. The fake host records calls for the form contract.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NoTokenGateModal } from './NoTokenGateModal'
import { hasToken } from '../../signals/ui'

const host = vi.hoisted(() => ({
  getMachineId: async () => 'example-host',
  getConfig: async () => ({ serverUrl: 'https://example.test/api' }),
  setConfig: vi.fn(async () => {}),
  createToken: vi.fn(async () => { throw Error('Unavailable') }),
}))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => host }))
const root = document.createElement('div')
beforeEach(async () => {
  hasToken.value = false
  document.body.append(root)
  await act(() => render(<NoTokenGateModal />, root))
})
afterEach(async () => {
  await act(() => render(null, root))
  root.remove()
  vi.clearAllMocks()
})
const submit = () => root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
it('keeps the host name as text and reports a failed request in place', async () => {
  expect(root.querySelectorAll('input')).toHaveLength(1)
  expect(root.querySelector('label')!.control?.id).toBe('gate-url')
  expect(root.textContent).toContain('Named after this computer: example-host')
  expect(root.querySelectorAll('[type=submit]')).toHaveLength(1)
  await act(async () => { submit() })
  expect(host.createToken).toHaveBeenCalledWith('https://example.test', 'example-host')
  expect(root.querySelector('[role=alert]')?.textContent).toBe('Unavailable')
})
it('connects an existing token through the same form without creating one', async () => {
  await act(() => root.querySelectorAll<HTMLButtonElement>('[role=tab]')[1]!.click())
  const field = root.querySelector<HTMLInputElement>('#gate-token')!
  expect(field.labels?.[0]?.textContent).toBe('Token')
  expect(root.querySelector('[type=submit]')?.textContent).toBe('Connect')
  await act(() => { field.value = ' example '; field.dispatchEvent(new Event('input')) })
  await act(async () => { submit() })
  expect(host.createToken).not.toHaveBeenCalled()
  expect(host.setConfig).toHaveBeenCalledWith({ serverUrl: 'wss://example.test', token: 'example' })
})
