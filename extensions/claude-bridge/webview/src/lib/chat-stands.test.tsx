// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { RestoringContent } from '../components/layout/EmptyState'
import { HistoryLoading } from '../components/jsonl-viewer/HistoryLoading'

const frame = (): Promise<unknown> => new Promise((done) => requestAnimationFrame(done))

it('tells the program once, when no loading is left on the page', async () => {
  const stands = vi.fn()
  ;(window as { __kaminStands?: () => void }).__kaminStands = stands
  const root = document.createElement('div')
  await act(() => { render(<RestoringContent />, root) })
  await act(() => { render(<HistoryLoading tabId="a" calm />, root) })
  await frame()
  expect(stands).not.toHaveBeenCalled()
  await act(() => { render(<p>Chat</p>, root) })
  await frame()
  expect(stands).toHaveBeenCalledOnce()
  await act(() => { render(<HistoryLoading tabId="a" />, root) })
  await act(() => { render(<p>Chat</p>, root) })
  await frame()
  expect(stands).toHaveBeenCalledOnce()
})