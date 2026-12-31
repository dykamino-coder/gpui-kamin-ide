// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'

const host = vi.hoisted(() => ({ says: (_tab: string, _status: unknown): void => {} }))
vi.mock('../../hooks/useBridge', () => {
  const bridge = {
    onJsonlStatus: (listener: typeof host.says) => { host.says = listener; return () => {} },
    onOlderPage: () => () => {},
    setLayout() {}, requestJsonlReplay() {}, requestOlderPage() {}, reportBoundTab() {},
  }
  return { useBridge: () => bridge }
})

import { JsonlViewer } from './JsonlViewer'
import { activeTabId, tabs } from '../../signals/tabs'
import { appendJsonlEntries, clearJsonlEntries, forgetJsonlTab } from '../../signals/jsonl'

const root = document.createElement('div')
const TAB = 'tab-first-frame'
const hostSays = (status: unknown): void => { act(() => host.says(TAB, status)) }

afterEach(() => {
  act(() => render(null, root))
  forgetJsonlTab(TAB)
})
describe('a chat whose history is still to come', () => {
  const quiet = 'No messages yet.'
  /** What the next frame shows: everything that waits for that frame is still to run. */
  const nextFrame = async (what: () => void): Promise<string> => {
    what()
    for (let turn = 0; turn < 5; turn++) await Promise.resolve()
    return root.textContent ?? ''
  }

  beforeEach(() => {
    tabs.value = ['other', TAB].map(id => ({ id, label: id, status: 'connected' } as never))
    activeTabId.value = 'other'
    act(() => render(<JsonlViewer />, root))
  })

  it('says so in its first frame', async () => {
    expect(await nextFrame(() => { activeTabId.value = TAB })).toContain('Loading conversation')
    hostSays({ replayComplete: true })
    expect(root.textContent).toContain(quiet)
  })

  it('is not called empty when only its replay ended in the background', async () => {
    hostSays({ replayComplete: true })
    expect(await nextFrame(() => { activeTabId.value = TAB })).not.toContain(quiet)
    hostSays({ replayComplete: false })
    expect(root.textContent).not.toContain(quiet)
    hostSays({ replayComplete: true })
    expect(root.textContent).toContain(quiet)
  })

  it('says so when its rows are wiped to come again, and not when it starts anew', async () => {
    const rows = [{ uuid: 'u', type: 'user', message: { role: 'user', content: 'привет' }, _ord: 1 } as never]
    act(() => { activeTabId.value = TAB })
    act(() => { appendJsonlEntries(TAB, rows) })
    hostSays({ replayComplete: true })
    expect(root.textContent).toContain('привет')
    expect(await nextFrame(() => clearJsonlEntries(TAB))).toContain('Loading conversation')
    act(() => { appendJsonlEntries(TAB, rows) })
    hostSays({ replayComplete: true })
    expect(await nextFrame(() => clearJsonlEntries(TAB, true))).toContain(quiet)
  })
})
