// A chat in a panel of its own, drawn by a clock the test moves. Import this
// before the chat's own modules.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, vi } from 'vitest'
import './host-history.test-support'
import { jsonlEntriesByTab } from '../../signals/jsonl'
import { boundTabId } from '../../signals/session-binding'
import { clearTabLoad } from '../../signals/tab-load'
import { activeTabId, tabs } from '../../signals/tabs'
import { showSystemLines } from '../../signals/turn-steps'

export const TAB = 'tab-paging'
export const panel = document.createElement('div')
export const root = document.createElement('div')
panel.className = 'chat-panel'
panel.append(root)
document.body.append(panel)

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => setTimeout(() => fn(0), 16) as unknown as number)
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
  vi.useFakeTimers()
  activeTabId.value = null
  boundTabId.value = null
  tabs.value = [{ id: TAB, label: 'Session', status: 'connected' } as never]
  jsonlEntriesByTab.value = new Map()
})
afterEach(() => {
  showSystemLines.value = false
  act(() => render(null, root))
  clearTabLoad(TAB)
  activeTabId.value = null
  boundTabId.value = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
