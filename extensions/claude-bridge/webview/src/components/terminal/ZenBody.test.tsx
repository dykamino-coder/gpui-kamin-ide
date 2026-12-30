// @vitest-environment jsdom
//! Проверка общей команды холста и сохранности содержимого одного чата.
import { afterEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { tabs } from '../../signals/tabs'
import { onePage } from '../../signals/ui'
import { ZenBody } from './ZenBody'

const h = vi.hoisted(() => ({ reportTerminalDrawn: vi.fn() }))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => h }))
vi.mock('./TerminalContainer', () => ({
  TerminalContainer: ({ tabId }: { tabId: string }) => <code>{tabId}</code>,
}))

const root = document.createElement('div')
const page = window as Window & { __kaminZenConsole?: boolean }
function flip(on: boolean) {
  act(() => {
    page.__kaminZenConsole = on
    window.dispatchEvent(new Event('kamin-zen-console'))
  })
}
function start(zen: boolean, state: object = {}) {
  onePage.value = zen ? { front: false, name: 'ours' } : undefined
  tabs.value = [{ id: 'ours', status: 'connected', ...state } as never]
  act(() => render(<ZenBody tabId="ours" feed={<article>History</article>}>
    <textarea /><details open><summary>Question</summary>Answer</details>
  </ZenBody>, root))
}
afterEach(() => {
  act(() => render(null, root))
  delete page.__kaminZenConsole
  tabs.value = []
  onePage.value = undefined
  h.reportTerminalDrawn.mockClear()
})

it('changes even a background panel and preserves the feed, draft and question', () => {
  start(true)
  const feed = root.querySelector('article')!
  feed.scrollTop = 43
  const draft = root.querySelector('textarea')!
  draft.value = 'keep'
  const question = root.querySelector('details')!
  flip(true)
  expect(root.querySelector('code')?.textContent).toBe('ours')
  expect(draft.closest('[inert]')).not.toBeNull()
  flip(false)
  expect(root.querySelector('code')).toBeNull()
  expect(h.reportTerminalDrawn).toHaveBeenCalledWith('ours', null)
  expect(root.querySelector('textarea')).toBe(draft)
  expect(draft.value).toBe('keep')
  expect(root.querySelector('article')?.scrollTop).toBe(43)
  expect(root.querySelector('details')).toBe(question)
  expect(question.open).toBe(true)
})

it('restores the preference only in Zen', () => {
  flip(true)
  start(false)
  expect(root.querySelector('code')).toBeNull()
  act(() => { onePage.value = { front: true, name: 'ours' } })
  expect(root.querySelector('code')).not.toBeNull()
  act(() => { Object.defineProperty(document, 'hidden', { configurable: true, value: true }) })
  try {
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(root.querySelector('code')).toBeNull()
  } finally { Reflect.deleteProperty(document, 'hidden') }
})

it.each([
  [{ dormant: true, status: 'disconnected' }, 'asleep'],
  [{ status: 'disconnected' }, 'disconnected'],
  [{ status: 'error' }, 'paused'],
  [{ engine: 'unknown' }, 'has no console'],
])('keeps chat actions usable without a running console (%s)', (state, text) => {
  start(true, state)
  flip(true)
  expect(root.querySelector('code')).toBeNull()
  expect(root.textContent).toContain(text)
  expect(root.querySelector('textarea')?.closest('[inert]')).toBeNull()
})
