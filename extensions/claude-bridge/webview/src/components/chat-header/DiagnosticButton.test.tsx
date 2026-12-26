// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { appendJsonlEntries, forgetJsonlTab } from '../../signals/jsonl'
import { activeTabId } from '../../signals/tabs'
import type { JsonlEntryData } from '../../types/jsonl'
import { DiagnosticButton } from './DiagnosticButton'

const { save, notice } = vi.hoisted(() => ({ save: vi.fn(), notice: vi.fn() }))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => ({ saveSessionDiag: save }) }))
vi.mock('../../signals/toasts', () => ({ showToast: notice }))

const root = document.createElement('div')
afterEach(() => {
  act(() => render(null, root))
  vi.clearAllMocks()
})

it('keeps cancellation silent and says why a save failed', async () => {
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
  expect(notice).toHaveBeenCalledExactlyOnceWith({ type: 'error', title: 'Could not save session diagnostic', message: 'write failed on private path' })
  expect(button.textContent).toBe('Save session diagnostic')
  await click()
  expect(button.textContent).toBe('Diagnostic saved')
  act(() => render(<DiagnosticButton tabId="two" />, root))
  expect(button.textContent).toBe('Save session diagnostic')
})

it('saves rows, drops and segment boundaries for the requested tab if focus changes', async () => {
  const previous = activeTabId.peek()
  try {
    const entry = (content: string): JsonlEntryData => ({
      type: 'user', uuid: 'shared', message: { role: 'user', content },
    })
    appendJsonlEntries('one', [entry('mine'), entry('my drop')])
    appendJsonlEntries('two', [
      entry('other'), entry('other drop'),
      { type: 'system', subtype: 'compact_boundary', uuid: 'boundary', timestamp: '2026-01-01T01:02:03Z' },
    ])
    activeTabId.value = 'one'
    act(() => render(<DiagnosticButton tabId="one" />, root))
    activeTabId.value = 'two'
    save.mockResolvedValueOnce({ success: true })
    await act(async () => { root.querySelector('button')!.click(); await Promise.resolve() })
    const json = save.mock.calls[0]![1] as string
    expect(json).not.toContain('other')
    expect(JSON.parse(json)).toMatchObject({
      tabId: 'one', store: [{ preview: 'mine' }], drops: [{ preview: 'my drop' }],
      render: { segments: [], activeSegmentIdx: 0 },
    })
  } finally {
    activeTabId.value = previous
    forgetJsonlTab('one')
    forgetJsonlTab('two')
  }
})
