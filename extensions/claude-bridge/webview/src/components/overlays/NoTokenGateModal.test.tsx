// @vitest-environment jsdom
// No network or token creation. The fake host records calls for the form contract.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NoTokenGateModal } from './NoTokenGateModal'
import { hasToken, onePage } from '../../signals/ui'

const host = vi.hoisted(() => ({
  getMachineId: async () => 'example-host',
  getConfig: async () => ({ serverUrl: 'https://example.test/api' }),
  setConfig: vi.fn(async () => {}),
  createToken: vi.fn(async () => { throw Error('Unavailable') }),
}))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => host }))
const root = document.createElement('div')
// The form waits for a waiting text that has just appeared: the age of the page is set, not that of the test.
const age = vi.spyOn(performance, 'now')
beforeEach(async () => {
  age.mockReturnValue(5000)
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

it('waits with the form while the waiting text has just appeared', async () => {
  await act(() => render(null, root))
  vi.useFakeTimers()
  try {
    age.mockReturnValue(450)
    await act(async () => { render(<NoTokenGateModal />, root); await vi.advanceTimersByTimeAsync(349) })
    expect(root.querySelector('form')).toBeNull()
    expect(root.textContent).toContain('Restoring your session')
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(root.querySelector('form')).not.toBeNull()
  } finally { vi.useRealTimers() }
})

it('of all chats on the screen the one in front asks, and it keeps what was typed', async () => {
  const url = () => root.querySelector<HTMLInputElement>('#gate-url')
  await act(() => { onePage.value = { name: 'Harbour', front: true } })
  await act(() => { url()!.value = 'typed.test'; url()!.dispatchEvent(new Event('input', { bubbles: true })) })
  await act(() => { onePage.value = { name: 'Harbour', front: false } })
  expect(root.querySelector('form')).toBeNull()
  expect(root.textContent).toBe('HarbourWaiting for the bridge token')
  await act(() => { onePage.value = { name: 'Harbour', front: true } })
  expect(url()!.value).toBe('typed.test')
  await act(() => { hasToken.value = true })
  expect(root.textContent).toBe('')
  onePage.value = undefined
})
