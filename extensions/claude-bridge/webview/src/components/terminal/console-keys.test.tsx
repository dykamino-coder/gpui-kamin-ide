// @vitest-environment jsdom
//! Каретка приходит вместе со строкой, в которую пишут, и ни у кого её не отнимает.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { listenForChatReturn } from '../../lib/chat-focus'
import { activeTabId, tabs } from '../../signals/tabs'
import { onePage } from '../../signals/ui'
import { ZenBody } from './ZenBody'

const h = vi.hoisted(() => ({ reportTerminalDrawn: vi.fn(), warmSession: vi.fn() }))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => h }))
vi.mock('./TerminalContainer', () => ({
  TerminalContainer: ({ onReady }: { onReady: (ok: boolean) => void }) =>
    <div class="xterm"><textarea class="xterm-helper-textarea" /><code onClick={() => onReady(true)} /></div>,
}))

const root = document.createElement('div')
const head = document.createElement('div')
const page = window as Window & { __kaminZenConsole?: boolean }
let keyboard = true
let stop: () => void

const field = () => root.querySelector<HTMLTextAreaElement>('#prompt-input')!
const console_ = () => root.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')!
const settle = () => act(() => { vi.runAllTimers() })
const firstFrame = () => {
  if (tabs.peek()[0]?.engine !== 'codex') console_().parentElement!.dataset.chatConsole = 'zen'
  act(() => root.querySelector('code')!.click())
  settle()
}
const tab = (state: object) => act(() => { tabs.value = [{ id: 'ours', status: 'connected', ...state } as never] })
function flip(on: boolean) {
  act(() => {
    const shell = page as Window & { __kaminWriterSwitch?: number }
    shell.__kaminWriterSwitch = (Math.abs(shell.__kaminWriterSwitch ?? 0) + 1) * (on ? 1 : -1)
    page.__kaminZenConsole = on
    window.dispatchEvent(new Event('kamin-zen-console'))
  })
  settle()
}
/** The shell gives the keyboard to this page, or takes it. */
function hand(on: boolean) {
  keyboard = on
  act(() => { window.dispatchEvent(new Event(on ? 'focus' : 'blur')) })
  settle()
}
/** What a browser does to an element that became inert; jsdom does not know it. */
const dropInert = () => {
  const at = document.activeElement
  if (at instanceof HTMLElement && at.closest('[inert]')) at.blur()
}
const press = (at: Element, key: string, more: object = {}) =>
  act(() => { at.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...more })) })

function start(state: object = {}) {
  onePage.value = { front: true, name: 'ours' }
  tab(state)
  act(() => render(<ZenBody tabId="ours" feed={<article>History</article>}><textarea id="prompt-input" /></ZenBody>, root))
}

beforeEach(() => {
  activeTabId.value = 'ours'
  stop = listenForChatReturn()
  vi.useFakeTimers()
  keyboard = true
  vi.spyOn(document, 'hasFocus').mockImplementation(() => keyboard)
  document.body.append(head, root)
})
afterEach(() => {
  stop()
  localStorage.clear()
  activeTabId.value = null
  act(() => render(null, root))
  head.replaceChildren()
  head.remove()
  root.remove()
  delete page.__kaminZenConsole
  tabs.value = []
  onePage.value = undefined
  document.getSelection()?.removeAllRanges()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('gives the keyboard to a console that is there before the field has it', () => {
  start()
  flip(true)
  firstFrame()
  expect(field().closest('[inert]')).not.toBeNull()
  expect(document.activeElement).toBe(console_())
})

it('gives it to the console as well when the page put the caret into the empty field first', () => {
  start()
  flip(true)
  act(() => field().focus())
  firstFrame()
  expect(field().closest('[inert]')).not.toBeNull()
  expect(document.activeElement).toBe(console_())
})

const type = (text: string) => act(() => {
  field().focus()
  field().value = text
  field().dispatchEvent(new Event('input', { bubbles: true }))
})

it.each([
  ['wrote in', () => type('a')],
  ['wrote in and emptied', () => { type('a'); type('') }],
  ['pressed', () => act(() => { field().dispatchEvent(new Event('pointerdown', { bubbles: true })); field().focus() })],
])('leaves it in the field the person %s before the console came', (_, does) => {
  start()
  flip(true)
  does()
  firstFrame()
  expect(document.activeElement).toBe(field())
  expect(field().closest('[inert]')).toBeNull()
  // Another window for a moment changes nothing.
  hand(false)
  hand(true)
  expect(field().closest('[inert]')).toBeNull()
})

it('comes to the console from a chat whose message has just gone', () => {
  start()
  type('a')
  type('')
  hand(false)
  flip(true)
  firstFrame()
  hand(true)
  expect(document.activeElement).toBe(console_())
})

it('takes it from a field that lost its place while the page had no keyboard', () => {
  start()
  hand(false)
  flip(true)
  // Such a page is not told of the focus until it has the keyboard.
  const told = (e: Event) => e.stopImmediatePropagation()
  window.addEventListener('focusin', told, true)
  act(() => field().focus())
  window.removeEventListener('focusin', told, true)
  firstFrame()
  expect(document.activeElement).not.toBe(console_())
  hand(true)
  expect(document.activeElement).toBe(console_())
})

it('takes nothing on the page of another chat, whatever comes there', () => {
  start()
  hand(false)
  flip(true)
  firstFrame()
  flip(false)
  flip(true)
  firstFrame()
  expect(document.activeElement).toBe(document.body)
})

it('comes with the line when the switch is turned by hand, and goes back with it', () => {
  start()
  hand(false)
  flip(true)
  firstFrame()
  hand(true)
  expect(document.activeElement).toBe(console_())
  hand(false)
  flip(false)
  expect(document.activeElement).toBe(document.body)
  hand(true)
  expect(document.activeElement).toBe(field())
})

it('comes with the console of a chat that had to be started', () => {
  start({ status: 'disconnected', dormant: true })
  flip(true)
  expect(document.activeElement).toBe(document.body)
  tab({})
  firstFrame()
  expect(document.activeElement).toBe(console_())
})

// Text that was typed before the page was there comes without a key.
it.each([['dialog', 'a'], ['menu', 'Unidentified']])('waits until a %s is closed, wherever its keyboard is', (role, key) => {
  start()
  const open = document.createElement('div')
  open.setAttribute('role', role)
  open.append(document.createElement('button'))
  head.append(open)
  act(() => open.querySelector('button')!.focus())
  flip(true)
  firstFrame()
  expect(document.activeElement).toBe(open.firstChild)
  act(() => open.querySelector('button')!.blur())
  settle()
  expect(document.activeElement).toBe(document.body)
  open.remove()
  press(document.body, key)
  expect(document.activeElement).toBe(console_())
})

it('keeps a name that is being changed, and comes after it', () => {
  start()
  const name = document.createElement('input')
  head.append(name)
  act(() => name.focus())
  flip(true)
  firstFrame()
  expect(document.activeElement).toBe(name)
  act(() => name.blur())
  settle()
  expect(document.activeElement).toBe(console_())
})

it('keeps a selection, also one that is only being made', () => {
  start()
  head.textContent = 'a name to copy'
  const point = (type: string) => act(() => { head.dispatchEvent(new Event(type, { bubbles: true })) })
  point('pointerdown')
  flip(true)
  firstFrame()
  expect(document.activeElement).toBe(document.body)
  document.getSelection()!.selectAllChildren(head)
  point('pointerup')
  settle()
  expect(document.activeElement).toBe(document.body)
  press(document.body, 'c', { ctrlKey: true })
  expect(document.activeElement).toBe(document.body)
  press(document.body, 'a')
  expect(document.activeElement).toBe(console_())
})

it('keeps the letters of the field and the field itself', () => {
  start()
  type('draft')
  flip(true)
  firstFrame()
  flip(false)
  expect(document.activeElement).toBe(field())
  expect(field().value).toBe('draft')
})

it('gives the field a letter typed into a console that only shows', () => {
  start({ engine: 'codex' })
  flip(true)
  firstFrame()
  dropInert()
  expect(field().closest('[inert]')).toBeNull()
  act(() => console_().focus())
  press(console_(), 'c', { ctrlKey: true })
  expect(document.activeElement).toBe(console_())
  press(console_(), 'a')
  expect(document.activeElement).toBe(field())
  act(() => console_().focus())
  flip(false)
  expect(document.activeElement).toBe(field())
})
it('a deliberate switch supersedes a draft, including the next letter on an unfocused page', () => {
  start()
  type('still here')
  flip(true)
  firstFrame()
  expect(field().closest('[inert]')).toBeNull()
  expect(document.activeElement).toBe(console_())
  act(() => console_().blur())
  press(document.body, 'Unidentified')
  expect(document.activeElement).toBe(console_())
  type('edited again')
  act(() => field().blur())
  press(document.body, 'x')
  expect(document.activeElement).toBe(field())
  flip(false)
  expect(document.activeElement).toBe(field())
  expect(field().value).toBe('edited again')
})

it('returns to a field after Zen discards its page without a press on the switch', () => {
  start()
  flip(true)
  type('half')
  firstFrame()
  act(() => render(null, root))
  start()
  field().value = 'half'
  firstFrame()
  expect(document.activeElement).toBe(field())
  expect(field().closest('[inert]')).toBeNull()
})
