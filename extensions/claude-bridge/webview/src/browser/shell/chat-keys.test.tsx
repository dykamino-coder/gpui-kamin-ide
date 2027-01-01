// @vitest-environment jsdom
// Who has pressed a chat types at once. The letters are for that chat, also
// while the keyboard is still on what was pressed or the host still opens it.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const restored = vi.hoisted(() => vi.fn())
vi.mock('../../lib/draft-owner', async original => ({ ...await original<object>(), returnToDraft: restored }))
import { activeTabId, tabs } from '../../signals/tabs'
import { shellState } from './state'
import { newSession } from './session-actions'
import { SessionSidebar } from './SessionSidebar'
import { SessionTabs } from './SessionTabs'

let root: HTMLElement
let opened: (id: string | null) => void
const field = () => root.querySelector<HTMLTextAreaElement>('#prompt-input')!
const chat = (id: string) => ({ id, label: id, status: 'connected', cwd: '/p', createdAt: '2027-01-01T00:00:00Z' }) as never
beforeEach(() => {
  root = document.createElement('div')
  document.body.append(root)
  restored.mockClear()
  tabs.value = [chat('a'), chat('b')]
  activeTabId.value = 'a'
  shellState.value = { ...shellState.value, expandedProjects: ['/p'] }
  Object.assign(window, { kaminBridge: {
    switchTab: vi.fn(), getConfig: async () => ({}), getSavedSessions: async () => [], onSavedSessionsChanged: () => () => {},
    createTab: () => new Promise(resolve => { opened = resolve }),
  } })
  act(() => render(<><SessionSidebar /><SessionTabs /><input id="search" /><textarea id="prompt-input" /></>, root))
})
afterEach(() => {
  act(() => render(null, root))
  root.remove()
  activeTabId.value = null
  tabs.value = []
  Reflect.deleteProperty(window, 'kaminBridge')
})

/** The browser gives a letter to whatever has the keyboard once its key is down. */
function type(text: string): void {
  for (const key of text) act(() => {
    const at = document.activeElement!
    if (!at.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))) return
    const to = document.activeElement
    if (to instanceof HTMLTextAreaElement || to instanceof HTMLInputElement) to.value += key
  })
}
const places = [['row', '.ws-session-open'], ['tab', '[role=tab]']] as const

it.each(places)('a letter typed at once after the click on the %s of a chat is in its field', (_, place) => {
  const other = root.querySelectorAll<HTMLElement>(place)[1]!
  other.focus()
  act(() => other.click())
  expect(activeTabId.value).toBe('b')
  type('hi')
  expect([field().value, document.activeElement]).toEqual(['hi', field()])
})

it.each(places)('a letter that comes while the %s is still pressed is for the pressed chat', (_, place) => {
  const other = root.querySelectorAll<HTMLElement>(place)[1]!
  const matches = other.matches.bind(other) as (query: string) => boolean
  const pressed = (now: boolean) => Object.assign(other, { matches: (query: string) => query === ':active' ? now : matches(query) })
  other.focus()
  // Whoever only passes it with the keyboard has chosen nothing.
  pressed(false)
  type('x')
  expect([activeTabId.value, field().value, document.activeElement]).toEqual(['a', '', other])
  pressed(true)
  type('hi')
  expect([activeTabId.value, field().value]).toEqual(['b', 'hi'])
})

/** As the page does when a chat comes on the screen. */
async function shown(id: string): Promise<void> {
  tabs.value = [...tabs.value, chat(id)]
  await act(async () => opened(id))
  field().value = ''
  field().focus()
}

it('what is typed while a new chat is being opened stands in it before the letters that follow', async () => {
  const button = root.querySelector<HTMLElement>('[aria-label="New session"]')!
  button.focus()
  await act(async () => button.click())
  // A space or Enter would press the button again.
  type('a bd'); act(() => { button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true })) })
  expect(button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))).toBe(false)
  await shown('c')
  type('cd')
  expect([field().value, activeTabId.value]).toEqual(['a bcd', 'c'])
  expect(restored).not.toHaveBeenCalled()
})

it('a palette that still has the keyboard, or gives it to the chat being left, does not keep the letters', async () => {
  const search = root.querySelector<HTMLInputElement>('#search')!
  search.focus()
  await act(async () => { void newSession(false) })
  type('a')
  field().focus()
  type('b')
  expect([search.value, field().value]).toEqual(['', ''])
  search.focus()
  await shown('c')
  expect(field().value).toBe('ab')
})

it('the text is not lost when the person goes on elsewhere or the chat does not open', async () => {
  const button = root.querySelector<HTMLElement>('[aria-label="New session"]')!
  const start = async () => { button.focus(); await act(async () => button.click()); type('ab') }
  await start()
  const search = root.querySelector<HTMLInputElement>('#search')!
  search.dispatchEvent(new Event('pointerdown', { bubbles: true })); search.focus()
  type('cd')
  expect(search.value).toBe('cd')
  await act(async () => opened('c'))
  expect(restored.mock.calls.map(([to, , draft]) => [to, draft.text])).toEqual([['c', 'ab']])
  await start()
  await act(async () => opened(null))
  expect(restored.mock.calls.slice(1).map(([to, , draft]) => [to, draft.text])).toEqual([['c', 'ab']])
})

it('a window that is open over the page keeps its keys', async () => {
  await act(async () => root.querySelector<HTMLElement>('[aria-label="New session"]')!.click())
  type('ab')
  const folders = document.createElement('div')
  folders.innerHTML = '<div role="dialog" aria-modal="true"><button>docs</button></div>'
  document.body.append(folders)
  const row = folders.querySelector('button')!
  row.focus()
  for (const at of [row, document.body]) for (const key of ['d', ' ', 'Enter', 'Backspace'])
    expect(at.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))).toBe(true)
  folders.remove()
  await shown('c')
  expect(field().value).toBe('ab')
})

it('the letters are in the draft, and the keys are free, when the chat opens without taking the keyboard', async () => {
  vi.useFakeTimers()
  try {
    const button = root.querySelector<HTMLElement>('[aria-label="New session"]')!
    button.focus()
    await act(async () => button.click())
    type('ab')
    tabs.value = [...tabs.value, chat('c')]
    await act(async () => opened('c'))
    type('c')
    expect(restored).not.toHaveBeenCalled()
    vi.advanceTimersByTime(600)
    expect(restored.mock.calls.map(([to, , draft]) => [to, draft.text])).toEqual([['c', 'abc']])
    expect(button.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true, cancelable: true }))).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})
