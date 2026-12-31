// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { listenForChatReturn } from '../../lib/chat-focus'
import { activeTabId, tabs } from '../../signals/tabs'
import { ChatHeaderStrip } from './ChatHeaderStrip'
import { AttachButton } from '../input-bar/AttachButton'
import { ModelDropdown } from '../dropdown/ModelDropdown'
import { PermissionsDropdown } from '../dropdown/PermissionsDropdown'

const bridge = vi.hoisted(() => ({
  invoke: async () => ({ ok: true, pinned: false, hasFolder: true }),
  onCommandsSnapshot: () => () => {}, onJsonlDownloadProgress: () => () => {},
  commandAction() {}, requestEngineModels() {}, requestCodexModels() {},
  changeModel: vi.fn(), changeEffort: vi.fn(), changePermissionMode: vi.fn(),
}))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridge }))

const root = document.createElement('div')
const button = (selector: string) => root.querySelector<HTMLButtonElement>(selector)!
const title = '.session-title'
const draft = () => root.querySelector<HTMLTextAreaElement>('#prompt-input')!
const line = () => root.querySelector<HTMLTextAreaElement>('[data-chat-console] textarea')!
function seed(field: HTMLTextAreaElement) {
  field.focus()
  field.value = 'some text'
  field.setSelectionRange(2, 5, 'backward')
}
function check(field: HTMLTextAreaElement) {
  expect(document.activeElement).toBe(field)
  expect([field.value, field.selectionStart, field.selectionEnd, field.selectionDirection])
    .toEqual(['some text', 2, 5, 'backward'])
}
async function press(key: string) {
  for (const type of ['keydown', 'keyup']) await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true }))
  })
}
async function click(selector: string) {
  const target = button(selector)
  await act(async () => {
    for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click']) {
      const allow = target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, detail: 1 }))
      // jsdom .click() alone misses the browser's mousedown focus transfer.
      if (type === 'mousedown' && allow) target.focus()
    }
  })
}

beforeEach(async () => {
  document.body.append(root)
  tabs.value = [{ id: 'a', nativeSessionId: 'native-a', label: 'A', status: 'connected' } as never]
  activeTabId.value = 'a'
  await act(async () => render(<>
    <ChatHeaderStrip />
    <div class="input-bar">
      <textarea id="prompt-input" />
      <div id="model"><ModelDropdown /></div>
      <div id="permissions"><PermissionsDropdown /></div>
      <AttachButton />
    </div>
    <div data-chat-console=""><textarea /></div>
  </>, root))
})
afterEach(() => {
  act(() => render(null, root))
  activeTabId.value = null
  tabs.value = []
  root.remove()
})

it('closes after an arrow on each released Escape and preserves the selection', async () => {
  seed(draft())
  for (let n = 0; n < 6; n++) {
    await click(title)
    const first = document.activeElement
    await press('ArrowDown')
    expect(document.activeElement).not.toBe(first)
    await press('Escape')
    expect(button(title).getAttribute('aria-expanded')).toBe('false')
    check(draft())
  }
})

it.each([title, '#model button', '#permissions button', '.attach-btn'])(
  '%s restores a pointer opener to the writer and a keyboard opener to the button', async selector => {
    seed(draft())
    await click(selector)
    expect(button(selector).getAttribute('aria-expanded')).toBe('true')
    await press('Escape')
    check(draft())
    const trigger = button(selector)
    trigger.focus()
    await act(async () => trigger.click())
    await press('Escape')
    expect(document.activeElement).toBe(trigger)
  },
)

it.each([
  ['#model', 'claude', bridge.changeModel],
  ['#model', 'effort-level', bridge.changeEffort],
  ['#permissions', 'console', bridge.changePermissionMode],
] as const)('returns immediately after picking an item in %s / %s', async (menu, id, change) => {
  const trigger = menu + ' button'
  const row = menu + ' [data-menu-row="' + id + '"]'
  for (const keyboard of [false, true]) {
    seed(draft())
    if (keyboard) {
      button(trigger).focus()
      await act(async () => button(trigger).click())
    } else await click(trigger)
    await click(row)
    change.mockClear()
    await click(row + ' + [role=menu] [data-menu-item][aria-checked=false]:not([aria-disabled=true])')
    expect(change).toHaveBeenCalledOnce()
    expect(button(trigger).getAttribute('aria-expanded')).toBe('false')
    if (keyboard) expect(document.activeElement).toBe(button(trigger))
    else check(draft())
  }
})

it.each([title, '#model button', '#permissions button', '.attach-btn'])(
  'remembers the keyboard opener %s even on a blank outside press', async selector => {
    const opener = button(selector)
    opener.focus()
    await act(async () => opener.click())
    await act(async () => {
      for (const type of ['pointerdown', 'mousedown']) {
        root.dispatchEvent(new MouseEvent(type, { bubbles: true }))
      }
    })
    ;(document.activeElement as HTMLElement).blur()
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(document.activeElement).toBe(opener)
  },
)

it('follows the header into background tasks and back to the live console', async () => {
  draft().parentElement!.setAttribute('inert', '')
  seed(line())
  await click(title)
  await click('.commands-toggle')
  expect(root.querySelector('[role=dialog]')?.contains(document.activeElement)).toBe(true)
  await press('Escape')
  check(line())
})

it('falls back to the current writer if the original disappears during a menu', async () => {
  seed(line())
  await click(title)
  line().parentElement!.setAttribute('hidden', '')
  await press('Escape')
  expect(document.activeElement).toBe(draft())
})

it('keeps the clicked editor on outside dismissal, or the writer if a blank area got the click', async () => {
  for (const other of [true, false]) {
    seed(draft())
    await click(title)
    await act(async () => {
      root.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
      if (other) line().focus()
      else (document.activeElement as HTMLElement).blur()
      await new Promise(resolve => setTimeout(resolve, 5))
    })
    expect(document.activeElement).toBe(other ? line() : draft())
  }
})

it('keeps an active draft, but falls back from the title to the selected Zen console', () => {
  const off = listenForChatReturn()
  const resume = () => window.dispatchEvent(new CustomEvent('kamin-resume-chat', { detail: 'native-a' }))
  try {
    line().parentElement!.dataset.chatConsole = 'zen'
    seed(line())
    seed(draft())
    resume()
    check(draft())
    button(title).focus()
    resume()
    check(line())
    expect(draft().value).toBe('some text')
  } finally { off() }
})

it('returns after a native question only in the matching chat, without taking a new menu', async () => {
  const off = listenForChatReturn()
  const resume = (detail: string) => window.dispatchEvent(new CustomEvent('kamin-resume-chat', { detail }))
  try {
    seed(draft())
    button(title).focus()
    resume('b')
    expect(document.activeElement).toBe(button(title))
    resume('native-a')
    check(draft())
    await click(title)
    const item = document.activeElement
    resume('native-a')
    expect(document.activeElement).toBe(item)
    await press('Escape')
    draft().parentElement!.setAttribute('inert', '')
    button(title).focus()
    resume('native-a')
    expect(document.activeElement).toBe(line())
  } finally { off() }
})
