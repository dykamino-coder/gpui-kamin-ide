// @vitest-environment jsdom
// Who has pressed a chat types at once. The letters are for that chat, also
// while the keyboard is still on what was pressed or the host still opens it.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const restored = vi.hoisted(() => vi.fn())
vi.mock('../../lib/draft-owner', async original => ({ ...await original<object>(), returnToDraft: restored }))
import { activeTabId, applyTabSwitch, pendingPick, tabs } from '../../signals/tabs'
import { shellState } from './state'
import { newSession } from './session-actions'
import { SessionSidebar } from './SessionSidebar'
import { SessionTabs } from './SessionTabs'
import { OpeningDrafts } from './OpeningDrafts'
import { unopened } from './typed-while-opening'
import { draftTab } from '../../lib/input-draft-port'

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
  act(() => render(<><SessionSidebar /><SessionTabs /><OpeningDrafts /><input id="search" /><textarea id="prompt-input" /></>, root))
})
afterEach(() => {
  vi.useRealTimers()
  act(() => render(null, root))
  unopened.value = []
  root.remove()
  activeTabId.value = null
  pendingPick.value = null
  tabs.value = []
  Reflect.deleteProperty(window, 'kaminBridge')
})

const places = [['row', '.ws-session-open'], ['tab', '[role=tab]']] as const
const startChat = async () => {
  const button = root.querySelector<HTMLElement>('.ws-new-tab')!
  button.focus()
  await act(async () => button.click())
  return opened
}

const drafts = () => restored.mock.calls.map(([to, , draft]) => [to, draft.text])

it.each(['getConfig', 'createTab'] as const)('keeps the first draft across a failed %s and a retry', async method => {
  tabs.value = []
  activeTabId.value = null
  let reject!: (error: Error) => void
  const failure = new Promise<never>((_, fail) => { reject = fail })
  const bridge = window.kaminBridge
  const original = bridge[method]
  Object.assign(bridge, { [method]: () => failure })
  await startChat()
  type('mine')
  await act(async () => reject(new Error('offline')))
  expect(unopened.peek().map(item => item.text)).toEqual(['mine'])
  expect(drafts()).toEqual([])
  await vi.waitFor(() => expect(root.querySelector('.ws-opening-draft p')?.textContent).toBe('mine'))
  Object.assign(bridge, { [method]: original })
  await startChat()
  type('!')
  await shown('first')
  expect(field().value).toBe('mine!')
  expect(root.querySelector('.ws-opening-draft')).toBeNull()
})

it.each(places)('a new session keeps its own letters after choosing another %s', async (_, place) => {
  const finish = await startChat()
  type('mine')
  const existing = root.querySelectorAll<HTMLElement>(place)[1]!
  existing.focus()
  act(() => existing.click())
  field().focus()
  type('other')
  await act(async () => finish('new'))
  expect([field().value, activeTabId.value, drafts()]).toEqual(['other', 'b', [['new', 'mine']]])
})

it.each([true, false])('the host announces creation before the reply, switched away: %s', async away => {
  const create = vi.spyOn(window.kaminBridge, 'createTab')
  const finish = await startChat()
  const id = create.mock.calls[0]![0].tabId!
  expect(id).toBeTruthy()
  type('new')
  if (away) {
    act(() => root.querySelectorAll<HTMLElement>('[role=tab]')[1]!.click())
    applyTabSwitch('b', undefined, 0, { request: pendingPick.peek()?.request })
  }
  tabs.value = [...tabs.value, chat(id)]
  // The page goes along with the host, as the chat's history is asked for then.
  expect(applyTabSwitch(id)).toBe(!away)
  expect(activeTabId.value).toBe(away ? 'b' : id)
  field().focus()
  type('!')
  await act(async () => finish(id))
  if (away) {
    expect(drafts()).toEqual([[id, 'new']])
    expect([activeTabId.value, field().value]).toEqual(['b', '!'])
  } else {
    expect([activeTabId.value, field().value]).toEqual([id, 'new!'])
  }
})

it('the previous field still has its old draft binding when focus arrives', async () => {
  vi.useFakeTimers()
  const finish = await startChat()
  type('new')
  await act(async () => finish('c'))
  draftTab.set(field(), 'a')
  field().focus()
  vi.advanceTimersByTime(600)
  expect([field().value, drafts()]).toEqual(['', [['c', 'new']]])
})

it('a switch without a click keeps the letters on each side of focus separate', async () => {
  const finish = await startChat()
  type('opening')
  activeTabId.value = 'b'
  field().focus()
  type('chosen')
  await act(async () => finish('new'))
  expect([field().value, drafts()]).toEqual(['chosen', [['new', 'opening']]])
})

it('changing tabs after the reply but before focus gives only later letters to the chosen chat', async () => {
  const finish = await startChat()
  type('before')
  await act(async () => finish('c'))
  act(() => root.querySelectorAll<HTMLElement>('[role=tab]')[1]!.click())
  field().focus()
  type('after')
  expect([field().value, drafts()]).toEqual(['after', [['c', 'before']]])
})

it.each([true, false])('letters on each side of the second press stay separate, first fails: %s', async fails => {
  const first = await startChat()
  type('one')
  const second = await startChat()
  type('two')
  await act(async () => first(fails ? null : 'first'))
  type('!')
  await act(async () => second('second'))
  field().focus()
  expect(field().value).toBe('two!')
  expect(drafts()).toEqual(fails ? [] : [['first', 'one']])
  if (fails) {
    await startChat()
    await shown('retry')
    expect(field().value).toBe('one')
  }
})

it('a failed folder draft waits for the same project', async () => {
  let cwd = '/left'
  Object.assign(window.kaminBridge, { selectFolder: async () => cwd })
  const start = async () => {
    root.querySelector<HTMLElement>('.ws-new-tab')!.focus()
    await act(async () => { void newSession(true) })
  }
  await start()
  type('left')
  await act(async () => opened(null))
  cwd = '/right'
  await start()
  type('right')
  await shown('right')
  expect(field().value).toBe('right')
  cwd = '/left'
  await start()
  await shown('left')
  expect(field().value).toBe('left')
})

for (const first of [0, 1]) for (const focus of ['before', 'after', 'never']) {
  it(`two quick openings, reply ${first + 1} first and focus ${focus}`, async () => {
    vi.useFakeTimers()
    const finish = [await startChat(), await startChat()]
    type('only')
    for (const index of [first, 1 - first]) {
      const id = index === 0 ? 'c' : 'd'
      tabs.value = [...tabs.value, chat(id)]
      if (index === 1 && focus === 'before') { activeTabId.value = id; field().focus() }
      await act(async () => finish[index]!(id))
      if (index === 1 && focus === 'after') field().focus()
    }
    vi.advanceTimersByTime(600)
    expect(activeTabId.value).toBe('d')
    expect([field().value, drafts()]).toEqual(focus === 'never' ? ['', [['d', 'only']]] : ['only', []])
  })
}

it('Enter cannot send the previous chat even before typing or after erasing everything', async () => {
  field().focus()
  await act(async () => { void newSession(false) })
  const key = (key: string) => field().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  const before = key('Enter')
  type('x')
  const back = key('Backspace')
  const after = key('Enter')
  await act(async () => opened(null))
  expect([before, back, after]).toEqual([false, false, false])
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
  expect(drafts()).toEqual([['c', 'ab']])
  await vi.waitFor(() => expect(root.querySelector('.ws-opening-draft p')?.textContent).toBe('ab'))
  await startChat()
  await shown('retry')
  expect(field().value).toBe('ab')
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
