// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { DiagnosticButton } from './DiagnosticButton'

const { save, notice } = vi.hoisted(() => ({ save: vi.fn(), notice: vi.fn() }))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => ({ saveSessionDiag: save }) }))
vi.mock('../../signals/toasts', () => ({ showToast: notice }))

const root = document.createElement('div')
afterEach(() => {
  act(() => render(null, root))
  vi.clearAllMocks()
})

it('keeps cancellation silent and reports actual save failures without private details', async () => {
  act(() => render(<DiagnosticButton tabId="one" />, root))
  const button = root.querySelector('button')!
  save.mockResolvedValueOnce({ success: false, error: 'Cancelled' })
    .mockRejectedValueOnce(new Error('Browser action cancelled'))
    .mockRejectedValueOnce(new Error('write failed on private path'))
    .mockResolvedValueOnce({ success: true })
  const click = () => act(async () => { button.click(); await Promise.resolve() })
  await click()
  await click()
  expect(notice).not.toHaveBeenCalled()
  await click()
  expect(notice).toHaveBeenCalledExactlyOnceWith({ type: 'error', title: 'Could not save session diagnostic' })
  expect(button.textContent).toBe('Save session diagnostic')
  await click()
  expect(button.textContent).toBe('Diagnostic saved')
  act(() => render(<DiagnosticButton tabId="two" />, root))
  expect(button.textContent).toBe('Save session diagnostic')
})
