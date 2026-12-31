// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, it } from 'vitest'
import { activeTabId, tabs } from '../../signals/tabs'
import { SessionTabs } from './SessionTabs'

it('returns a tab context menu to the draft on right click and to the tab on keyboard access', () => {
  const root = document.createElement('div')
  document.body.append(root)
  activeTabId.value = 'a'
  tabs.value = [{ id: 'a', label: 'A', status: 'connected' } as never]
  try {
    act(() => render(<><SessionTabs /><textarea id="prompt-input" /></>, root))
    const tab = root.querySelector<HTMLElement>('[role=tab]')!
    const field = root.querySelector('textarea')!
    for (const origin of [field, tab]) {
      origin.focus()
      act(() => {
        if (origin === field && tab.dispatchEvent(new MouseEvent('mousedown', {
          button: 2, bubbles: true, cancelable: true,
        }))) tab.focus()
        tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
      })
      expect(document.activeElement?.getAttribute('role')).toBe('menuitem')
      for (const type of ['keydown', 'keyup']) act(() => {
        document.activeElement!.dispatchEvent(new KeyboardEvent(type, { key: 'Escape', bubbles: true }))
      })
      expect(document.activeElement).toBe(origin)
    }
  } finally {
    act(() => render(null, root))
    root.remove()
    activeTabId.value = null
    tabs.value = []
  }
})
