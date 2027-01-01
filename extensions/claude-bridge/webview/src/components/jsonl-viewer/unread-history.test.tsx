// @vitest-environment jsdom
// A chat whose last rows draw nothing: the ones above them are still to be read.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'

import { bridge, hostSays, hostSends } from './host-history.test-support'
import { root, TAB } from './paged-chat.test-support'
import { JsonlViewer } from './JsonlViewer'
import { activeTabId } from '../../signals/tabs'
import { appendJsonlEntries, forgetJsonlTab } from '../../signals/jsonl'

const later = (ms: number): void => { act(() => { vi.advanceTimersByTime(ms) }) }
const page = (what: object): void => hostSends(TAB, { beforePos: 900, ...what })

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500)
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(500)
  activeTabId.value = TAB
  act(() => render(<JsonlViewer />, root))
  act(() => { appendJsonlEntries(TAB, [{ type: 'permission-mode', permissionMode: 'default', _pos: 900 } as never]) })
  hostSays(TAB, { replayComplete: true })
  later(1000)
})
afterEach(() => forgetJsonlTab(TAB))

it('loads until the rows above come', () => {
  expect(root.textContent).toContain('Loading conversation')
  expect(bridge.loadOlderPage).toHaveBeenCalledExactlyOnceWith(TAB, 900, expect.any(Number), undefined)
  page({ nextPos: 0, records: [{ type: 'user', uuid: 'u', _pos: 0, message: { role: 'user', content: 'the question' } }] })
  later(100)
  expect(root.textContent).toContain('the question')
  expect(root.textContent).not.toContain('Loading conversation')
})

it('is empty when the start of the history has nothing to draw', () => {
  page({ nextPos: 0 })
  expect(root.textContent).toBe('No messages yet.')
})

it('does not wait for ever for a page that no one answers', () => {
  later(15_000)
  later(50)
  expect(bridge.loadOlderPage).toHaveBeenCalledTimes(2)
  expect(root.textContent).toContain('Loading conversation')
  later(15_000)
  expect(root.querySelector('[role="alert"]')?.textContent).toContain('History not loaded')
  // It goes on asking, and an answer shows the chat.
  later(50)
  expect(bridge.loadOlderPage).toHaveBeenCalledTimes(3)
  page({ nextPos: 0, records: [{ type: 'user', uuid: 'u', _pos: 0, message: { role: 'user', content: 'the question' } }] })
  later(100)
  expect(root.textContent).toContain('the question')
  expect(root.querySelector('[role="alert"]')).toBeNull()
})

it('says that they did not come, and asks again on Retry', () => {
  page({ unavailable: true })
  later(2000)
  later(50)
  expect(bridge.loadOlderPage).toHaveBeenCalledTimes(2)
  page({ unavailable: true })
  expect(root.querySelector('[role="alert"]')?.textContent).toContain('History not loaded')
  act(() => root.querySelector<HTMLButtonElement>('[role="alert"] button')!.click())
  expect(bridge.requestJsonlReplay).toHaveBeenLastCalledWith(TAB)
  hostSays(TAB, { replayComplete: true })
  later(50)
  later(500)
  expect(bridge.loadOlderPage).toHaveBeenCalledTimes(3)
  expect(root.textContent).toContain('Loading conversation')
})
