// @vitest-environment jsdom
//! Проверка общей команды холста и сохранности содержимого одного чата.
import { afterEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { tabs } from '../../signals/tabs'
import { jsonlEntriesByTab } from '../../signals/jsonl-store'
import { onePage, setTabHibernation } from '../../signals/ui'
import { consoleCheck } from '../../signals/connection'
import { ZenBody } from './ZenBody'

const h = vi.hoisted(() => ({ showConsole: vi.fn(), reportTerminalDrawn: vi.fn(), warmSession: vi.fn(), submitText: vi.fn() }))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => h }))
vi.mock('./TerminalContainer', () => ({
  TerminalContainer: ({ tabId, onReady }: { tabId: string; onReady: (ok: boolean) => void }) =>
    <code onClick={() => onReady(true)}>{tabId}</code>,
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
  document.body.append(root)
  onePage.value = zen ? { front: false, name: 'ours' } : undefined
  tabs.value = [{ id: 'ours', status: 'connected', ...state } as never]
  act(() => render(<ZenBody tabId="ours" feed={<article>History</article>}>
    <textarea onKeyDown={e => { if (e.key === 'Enter') h.submitText('ours', e.currentTarget.value) }} /><details open><summary>Question</summary>Answer</details>
  </ZenBody>, root))
}
afterEach(() => {
  act(() => render(null, root))
  delete page.__kaminZenConsole
  tabs.value = []
  onePage.value = undefined
  root.remove()
  setTabHibernation('ours', null)
  jsonlEntriesByTab.value = new Map()
  vi.clearAllMocks()
})

it('says each time that its console stands, once that is drawn', async () => {
  const stands = vi.fn(), frames = async () => { for (let i = 0; i < 4; i++) await new Promise(done => requestAnimationFrame(done)) }
  ;(window as { __kaminStands?: () => void }).__kaminStands = stands
  const draws = () => act(() => root.querySelector('code')!.click())
  start(true)
  for (const times of [1, 2]) {
    flip(true)
    await frames()
    expect(stands, 'its text is still to come').toHaveBeenCalledTimes(times - 1)
    draws()
    await frames()
    expect(stands).toHaveBeenCalledTimes(times)
    flip(false)
  }
  // Nothing to wait for: the words for it stand there.
  act(() => { tabs.value = [{ id: 'ours', status: 'disconnected' } as never] })
  flip(true)
  await frames()
  expect(stands).toHaveBeenCalledTimes(3)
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
  act(() => root.querySelector('code')!.click())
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
  [{ dormant: true, status: 'disconnected' }, 'Starting the console'],
  [{ manuallyDisconnected: true, status: 'disconnected' }, 'Disconnected'],
  [{ refusal: 'session-limit', status: 'connecting' }, 'Session limit'],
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

it.each(['claude', 'codex', 'antigravity'])('opens %s without a turn and keeps typing through the first frame', engine => {
  start(true, { engine, status: 'disconnected', dormant: true })
  jsonlEntriesByTab.value = new Map([['ours', [
    { type: 'user', message: { content: 'first\n<bridge-context>hidden</bridge-context>' } },
    { type: 'assistant', engine, message: { content: [{ type: 'text', text: 'reply' }] } },
  ]]])
  expect(h.warmSession).not.toHaveBeenCalled()
  flip(true)
  expect(h.warmSession).toHaveBeenCalledWith('ours')
  expect(h.submitText).not.toHaveBeenCalled()
  expect(root.textContent).toContain('first')
  expect(root.textContent).toContain('reply')
  expect(root.textContent).not.toContain('hidden')
  const field = root.querySelector('textarea')!
  act(() => {
    field.focus()
    field.value = 'a'
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => { tabs.value = [{ id: 'ours', status: 'connected', engine } as never] })
  act(() => root.querySelector('code')!.click())
  expect(h.warmSession).toHaveBeenCalledTimes(1)
  expect(root.textContent).not.toContain('Output only')
  expect(document.activeElement).toBe(field)
  expect(field.closest('[inert]')).toBeNull()
  field.value += ' whole sentence'
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  expect(h.submitText.mock.calls).toEqual([['ours', 'a whole sentence']])
  act(() => field.blur())
  expect(field.closest('[inert]')).toBeNull()
})

it('says when no console comes: at once with a reason, else after its patience', () => {
  const none = () => root.querySelector('[data-no-console]') !== null
  start(true, { manuallyDisconnected: true, status: 'disconnected' })
  expect(none()).toBe(true)
  act(() => render(null, root))
  vi.useFakeTimers()
  try {
    start(true)
    flip(true)
    act(() => { vi.advanceTimersByTime(29_000) })
    expect(none()).toBe(false)
    act(() => { vi.advanceTimersByTime(2_000) })
    expect(none()).toBe(true)
    act(() => root.querySelector('code')!.click())
    expect(none()).toBe(false)
  } finally { vi.useRealTimers() }
})

it('starts a server-side idle chat once on reveal, never while hidden or after a manual disconnect', () => {
  start(true)
  setTabHibernation('ours', 'asleep')
  expect(h.warmSession).not.toHaveBeenCalled()
  flip(true)
  act(() => { tabs.value = [...tabs.value] })
  expect(h.warmSession.mock.calls).toEqual([['ours']])
  flip(false)
  act(() => { tabs.value = [{ id: 'ours', status: 'disconnected', manuallyDisconnected: true } as never] })
  flip(true)
  expect(h.warmSession).toHaveBeenCalledTimes(1)
})

it('releases the console as a Zen card leaves the viewport and waits for the next look', () => {
  start(true)
  flip(true)
  flip(false)
  h.warmSession.mockClear()
  act(() => setTabHibernation('ours', 'asleep'))
  expect(h.warmSession).not.toHaveBeenCalled()
  flip(true)
  expect(h.warmSession).toHaveBeenCalledTimes(1)
  expect(h.showConsole.mock.calls).toEqual([['ours', true], ['ours', false], ['ours', true]])
})

it('restates a surviving console to a new host and on a late reveal without remounting', () => {
  start(true, { sessionId: 'before' })
  flip(true)
  const terminal = root.querySelector('code')
  act(() => {
    window.dispatchEvent(new Event('kamin-host-replaced'))
    tabs.value = [{ id: 'ours', status: 'connected', sessionId: 'after' } as never]
  })
  act(() => { consoleCheck.value++ })
  expect(h.showConsole.mock.calls).toEqual(Array(3).fill(['ours', true]))
  expect(root.querySelector('code')).toBe(terminal)
  flip(false)
  h.warmSession.mockClear()
  act(() => {
    window.dispatchEvent(new Event('kamin-host-replaced'))
    consoleCheck.value++
    setTabHibernation('ours', 'asleep')
  })
  expect(h.warmSession).not.toHaveBeenCalled()
  expect(h.showConsole.mock.calls.at(-1)).toEqual(['ours', false])
})

it('asks the replacement to wake a visible sleeper even when its state did not change', () => {
  start(true, { status: 'disconnected', dormant: true })
  flip(true)
  act(() => { window.dispatchEvent(new Event('kamin-host-replaced')) })
  expect(h.warmSession.mock.calls).toEqual([['ours'], ['ours']])
})
