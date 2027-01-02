// @vitest-environment jsdom
//! Полоса вместе с общей подложкой, включая переход за границу окна.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Strip } from '../../components/ui/Strip'
import { activeTabId, ghostPinnedTabs, pendingPick, tabs, topTabsOrder } from '../../signals/tabs'
import { SessionTabs } from './SessionTabs'
import { activateSession, closeSession, renameSession } from './session-actions'
import { scheduleSaveTabsState } from '../../lib/tabs-persist'

vi.mock('./session-actions', () => ({ activateSession: vi.fn(), closeSession: vi.fn(), renameSession: vi.fn() }))
vi.mock('../../lib/tabs-persist', async original => ({ ...await original<object>(), scheduleSaveTabsState: vi.fn() }))

let root: HTMLElement
let list: HTMLElement
const find = (selector: string) => root.querySelector<HTMLElement>(selector)!
const key = (key: string, shiftKey = false) => act(() => {
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, cancelable: true, bubbles: true }))
  document.activeElement!.dispatchEvent(new KeyboardEvent('keyup', { key, shiftKey, bubbles: true }))
})
const mouse = (selector: string, type: string) => act(() => {
  find(selector).dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, detail: 2 }))
})

beforeEach(() => {
  root = document.body.appendChild(document.createElement('div'))
  tabs.value = Array.from({ length: 150 }, (_, i) => ({ id: 't' + i, label: 'Chat ' + i, createdAt: String(i) } as never))
  topTabsOrder.value = tabs.value.map(t => t.id)
  ghostPinnedTabs.value = [{ id: 'g', cwd: '/g', title: 'Sleeping' } as never]
  activeTabId.value = 't0'
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1294)
  vi.spyOn(topTabsOrder.value, 'indexOf')
  act(() => render(<div class="ws-chat-strip"><Strip items=".ws-session-tab,.ws-chat-strip > .ws-icon" /><SessionTabs /></div>, root))
  list = find('[role=tablist]')
})
afterEach(() => {
  act(() => render(null, root))
  root.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  pendingPick.value = null
  tabs.value = []; ghostPinnedTabs.value = []; activeTabId.value = null; topTabsOrder.value = []
})

it('fits equally at 200 down to 132 before scrolling, independently of selection', () => {
  const all = tabs.value
  const fit = (live: number, width: number, extent: number) => {
    act(() => { tabs.value = all.slice(0, live) })
    for (const tab of list.querySelectorAll<HTMLElement>('[role=tab]')) expect(tab.style.width).toBe(width + 'px')
    expect(find('.ws-tab-track').style.width).toBe(extent + 'px')
  }
  fit(5, 200, 1210)
  fit(7, 160, 1294)
  act(() => { activeTabId.value = 't6' })
  expect(find('[aria-selected=true]').style.width).toBe('160px')
  expect(list.scrollLeft).toBe(0)
  fit(9, 132, 1338)
})

it('accepts successive fast clicks on live crosses but protects a sleeping pin', () => {
  act(() => find('[data-tab-id=t0] button:last-child').click())
  act(() => { tabs.value = tabs.value.slice(1) })
  mouse('[data-tab-id=t1] button:last-child', 'click')
  expect(vi.mocked(closeSession).mock.calls).toEqual([['t0'], ['t1']])
  mouse('.sleeping button:last-child', 'click')
  expect(ghostPinnedTabs.value).toHaveLength(1)
})

it('bounds DOM, reveals external choices, and leaves manual scrolling alone on updates', () => {
  expect(list.querySelectorAll('[role=tab]').length).toBeLessThanOrEqual(16)
  expect(find('[data-tab-id=t0]').style.insetInlineStart).toBe('134px')
  expect(find('.ws-tab-track').style.width).toBe('20232px')
  act(() => { activeTabId.value = 't149' })
  expect(find('[aria-selected=true]').dataset.tabId).toBe('t149')
  expect(list.scrollLeft).toBe(20232 - 1294)
  expect(topTabsOrder.value.indexOf).not.toHaveBeenCalled()
  for (let i = 0; i < 30; i++) {
    act(() => { list.scrollLeft = i * 360; list.dispatchEvent(new Event('scroll')) })
    expect(list.querySelectorAll('[role=tab]').length).toBeLessThanOrEqual(18)
  }
  expect(find('[data-tab-id=t78]')).toBeTruthy()
  act(() => { tabs.value = [...tabs.value, { id: 'new', createdAt: 'z' } as never] })
  expect(list.scrollLeft).toBe(29 * 360)
  act(() => { ghostPinnedTabs.value = [...ghostPinnedTabs.value, { id: 'g2', cwd: '/g2' } as never] })
  expect(list.scrollLeft).toBe(29 * 360 + 134)
  act(() => { pendingPick.value = { tab: 't149', request: 'again' } })
  expect(list.scrollLeft).toBe(20366 - 1294)
})

it('recycles offscreen nodes with the new name and action, keeping the selected node', () => {
  const selected = find('[aria-selected=true]')
  const before = new Set(list.querySelectorAll('[role=tab]'))
  act(() => { list.scrollLeft = 134 * 60; list.dispatchEvent(new Event('scroll')) })
  expect(find('[aria-selected=true]')).toBe(selected)
  const recycled = find('[data-tab-id=t60]')
  expect(before.has(recycled)).toBe(true)
  expect(recycled.textContent).toBe('Chat 60')
  act(() => recycled.click())
  expect(activateSession).toHaveBeenCalledExactlyOnceWith('t60')
})

it('retains a drag source while scrolling at the edge and drops beyond the final live tab', () => {
  const source = find('[data-tab-id=t2]')
  list.getBoundingClientRect = () => new DOMRect(50, 0, 1294, 38)
  const type = 'application/x-workspace-session'
  const dataTransfer = { types: [type], getData: () => 't2', setData: vi.fn() }
  const drag = (node: HTMLElement, name: string) => act(() => {
    const e = new MouseEvent(name, { bubbles: true, cancelable: true, clientX: 1343 })
    node.dispatchEvent(Object.assign(e, { dataTransfer }))
  })
  let advance!: FrameRequestCallback
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { advance = fn; return 7 })
  const cancel = vi.fn()
  vi.stubGlobal('cancelAnimationFrame', cancel)
  drag(source, 'dragstart')
  drag(list, 'dragover')
  act(() => advance(performance.now() + 16))
  expect(list.scrollLeft).toBeGreaterThan(0)
  act(() => { list.scrollLeft = 20232 - 1294; list.dispatchEvent(new Event('scroll')) })
  expect(find('[data-tab-id=t2]')).toBe(source)
  drag(list, 'drop')
  expect(topTabsOrder.value.at(-1)).toBe('t2')
  expect(cancel).toHaveBeenCalledWith(7)
})

it('has one stop, navigates the full order without opening, and reaches actions', () => {
  const stops = () => [...list.querySelectorAll<HTMLElement>('[role=tab],button')].filter(el => el.tabIndex === 0)
  expect(stops()).toHaveLength(1)
  act(() => stops()[0]!.focus())
  key('End')
  expect(document.activeElement).toBe(find('[data-tab-id=t149]'))
  act(() => { list.scrollLeft = 0; list.dispatchEvent(new Event('scroll')) })
  expect(document.activeElement).toBe(find('[data-tab-id=t149]'))
  expect(stops()[0]).toBe(document.activeElement)
  key('ArrowRight')
  expect(document.activeElement).toBe(find('.sleeping'))
  key('ArrowRight')
  key('ArrowDown')
  expect(document.activeElement).toBe(find('.ws-pin'))
  key('ArrowDown')
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Close tab')
  key('ArrowDown')
  key('Home')
  expect(document.activeElement).toBe(find('.sleeping'))
  list.style.direction = 'rtl'
  key('ArrowLeft')
  expect(document.activeElement).toBe(find('[data-tab-id=t0]'))
  expect(activateSession).not.toHaveBeenCalled()
  key('Enter')
  expect(activateSession).toHaveBeenCalledExactlyOnceWith('t0')
  expect(stops()).toHaveLength(1)
})

it('only forgets a sleeping pin by explicit menu command', () => {
  mouse('.sleeping', 'contextmenu')
  expect(ghostPinnedTabs.value).toHaveLength(1)
  expect(scheduleSaveTabsState).not.toHaveBeenCalled()
  expect(find('[role=menu]')).toBeTruthy()
  const forget = [...root.querySelectorAll<HTMLElement>('[role=menuitem]')].find(el => /Unpin/.test(el.textContent!))!
  act(() => forget.click())
  expect(ghostPinnedTabs.value).toHaveLength(0)
  expect(scheduleSaveTabsState).toHaveBeenCalledTimes(1)
})

it.each(['.sleeping', '[data-tab-id=t0]'])('opens %s menu by keyboard', selector => {
  act(() => find(selector).focus())
  key('ContextMenu')
  expect(document.activeElement?.getAttribute('role')).toBe('menuitem')
  key('Escape')
  expect(document.activeElement).toBe(find(selector))
  key('F10', true)
  expect(find('[role=menu]')).toBeTruthy()
})

it('renames only on the name', () => {
  for (const part of ['', ' .ws-pin i', ' button:last-child i']) mouse('[data-tab-id=t0]' + part, 'dblclick')
  expect(renameSession).not.toHaveBeenCalled()
  mouse('[data-tab-id=t0] > span', 'dblclick')
  expect(renameSession).toHaveBeenCalledExactlyOnceWith('t0')
})
