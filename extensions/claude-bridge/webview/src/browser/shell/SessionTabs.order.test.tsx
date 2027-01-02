// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { activeTabId, tabs, topTabsOrder } from '../../signals/tabs'
import { SessionTabs } from './SessionTabs'

vi.mock('../../lib/webview-api', async original => ({ ...await original<object>(), isBrowserHost: () => true }))
const bridge = vi.hoisted(() => ({ onCommandsSnapshot: () => () => {}, onJsonlDownloadProgress: () => () => {}, commandAction() {} }))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridge }))
import { ChatHeaderStrip } from '../../components/chat-header/ChatHeaderStrip'

const TYPE = 'application/x-workspace-session'
let root: HTMLElement
const shown = () => [...root.querySelectorAll<HTMLElement>('[data-tab-id]')]
const order = () => shown().map(tab => tab.dataset.tabId).join('')

beforeEach(() => {
  root = document.createElement('div')
  document.body.append(root)
  topTabsOrder.value = []
  tabs.value = ['a', 'b', 'c'].map((id, i) => ({ id, label: `#${i + 1}`, folderName: 'project', cwd: '/project', status: 'connected', createdAt: String(i) }) as never)
  activeTabId.value = 'a'
  act(() => render(<><ChatHeaderStrip /><SessionTabs /></>, root))
})
afterEach(() => {
  act(() => render(null, root))
  root.remove()
  activeTabId.value = null
  tabs.value = []
})

/** Lets the tab go at `x`; each tab on the screen is 100 wide. */
function drop(id: string, x: number): void {
  shown().forEach((tab, i) => { tab.getBoundingClientRect = () => new DOMRect(i * 100, 0, 100, 38) })
  const over = shown()[Math.floor(x / 100)] ?? root.querySelector('.ws-session-tabs')!
  const event = Object.assign(new MouseEvent('drop', { clientX: x, bubbles: true, cancelable: true }),
    { dataTransfer: { types: [TYPE], getData: () => id } })
  act(() => { over.dispatchEvent(event) })
}

it('puts a dragged tab at any place, the last one too', () => {
  expect(order()).toBe('abc')
  drop('a', 290)
  expect(order()).toBe('bca')
  drop('a', 10)
  expect(order()).toBe('abc')
  drop('a', 160)
  expect(order()).toBe('bac')
  // Beside the tabs, where the strip is empty.
  drop('b', 900)
  expect(order()).toBe('acb')
  // At its own place nothing moves.
  drop('c', 180)
  expect(order()).toBe('acb')
})

it('moves in creation order even when the snapshot arrived out of order', () => {
  act(() => { tabs.value = [...tabs.value].reverse() })
  expect(order()).toBe('abc')
  drop('a', 290)
  expect(order()).toBe('bca')
})

it('calls a chat the same on its tab and in its head, from the first frame and with a title', () => {
  const names = () => [shown()[0]!.querySelector(':scope > span')!.textContent, root.querySelector('.session-title')!.getAttribute('aria-label')]
  expect(names()).toEqual(['#1 project', '#1 project'])
  act(() => { tabs.value = tabs.value.map(tab => ({ ...tab, sessionTitle: 'Same topic' })) })
  expect(names()).toEqual(['1 · Same topic', '1 · Same topic'])
})
