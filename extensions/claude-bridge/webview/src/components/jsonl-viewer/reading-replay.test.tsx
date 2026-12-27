// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import type { KaminBridgeApi, LayoutState } from '@kamin/bridge-contracts/types'
import { getJsonlEntries, jsonlEntriesByTab } from '../../signals/jsonl'
import { watchReading } from '../../signals/reading'
import { bindPlaces, save, tabScrollMemory } from '../../signals/scroll-memory'
import type { JsonlEntryData } from '../../types/jsonl'
import { activeTabId, tabs } from '../../signals/tabs'
import { useChatScrollPin } from './useChatScrollPin'
import { useJsonlReplay } from './useJsonlReplay'

vi.mock('../../lib/webview-api', () => ({ vscodeApi: { getState: () => ({}), setState: vi.fn() } }))

afterEach(() => {
  save()
  bindPlaces()
  tabScrollMemory.clear()
  jsonlEntriesByTab.value = new Map()
  tabs.value = []
  activeTabId.value = null
  vi.unstubAllGlobals()
})

it.each(['before rows', 'before completion', 'after completion', 'following', 'manual scroll', 'explicit end'])(
  'restores a resumed chat when its layout arrives %s',
  async order => {
    const tab = { id: 'T', conversationId: 'A' }
    const panel = document.createElement('div')
    panel.className = 'chat-panel'
    let top = 0
    Object.defineProperties(panel, {
      scrollHeight: { get: () => panel.querySelector('[data-row-key]') ? 1800 : 500 },
      clientHeight: { value: 500 },
      scrollTop: { get: () => top, set: (n: number) => { top = Math.min(panel.scrollHeight - 500, Math.max(0, n)) } },
    })
    let nextFrame = 0
    const frames = new Map<number, FrameRequestCallback>()
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => {
      frames.set(++nextFrame, run)
      return nextFrame
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
    let complete!: () => void
    const bridge = {
      onJsonlStatus(listener: (id: string, status: { replayComplete: boolean }) => void) {
        complete = () => listener(tab.id, { replayComplete: true })
        return () => {}
      },
      requestJsonlReplay: vi.fn(),
    }
    function Chat() {
      const rows = getJsonlEntries(tab.id)
      const { containerRef } = useChatScrollPin(tab.id, rows)
      useJsonlReplay(bridge as unknown as KaminBridgeApi, tab.id, () => {})
      return (
        <div ref={containerRef}>
          {rows.length > 0 && <div data-row-key="same" ref={row => {
            if (row) row.getBoundingClientRect = () => new DOMRect(0, 73 - top, 500, 1727)
          }}>same</div>}
        </div>
      )
    }

    const place = { scrollTop: 81, atBottom: false, changedAt: 1, anchor: { key: 'same', offset: -8 } }
    const layout: LayoutState = { reading: { owners: [tab], places: [[tab.id, place]] } }
    let stored = place.scrollTop
    bindPlaces(patch => {
      const [owner, position] = patch.reading!.places![0]
      expect(owner).toBe('chat:A')
      stored = position.scrollTop
    })
    let resolve!: (layout: LayoutState) => void
    const pending = new Promise<LayoutState>(done => { resolve = done })
    const reply = () => act(async () => {
      resolve(layout)
      await pending
    })
    const stop = watchReading({ getLayout: () => pending }, [])
    const fill = () => {
      jsonlEntriesByTab.value = new Map([[tab.id, [{ uuid: 'same', type: 'user', message: { content: 'same' } } as JsonlEntryData]]])
    }
    try {
      tabs.value = [tab] as typeof tabs.value
      activeTabId.value = tab.id
      act(() => render(<Chat />, panel))
      if (order === 'before rows') {
        await reply()
        expect(tabScrollMemory.get(tab.id)?.scrollTop).toBe(81)
        // Completion can arrive while the first rows are still being prepared.
        act(() => {
          fill()
          complete()
        })
      } else {
        act(fill)
        expect(top).toBe(1300)
        if (order === 'before completion') await reply()
        act(complete)
        if (order === 'following') {
          // Once the opening hold ends, a programmatic scroll event can
          // still arrive before the host's reply.
          for (let frame = 0; frame < 5; frame++) {
            const pending = [...frames.values()]
            frames.clear()
            for (const run of pending) run(performance.now())
          }
          panel.dispatchEvent(new Event('scroll'))
        }
        if (order === 'manual scroll') {
          panel.dispatchEvent(new WheelEvent('wheel', { deltaY: -400 }))
          panel.scrollTop = 900
          panel.dispatchEvent(new Event('scroll'))
        }
        if (order === 'explicit end') window.__scrollChatToBottom?.()
        if (order !== 'before completion') await reply()
      }
      save()
      const expected = order === 'manual scroll' ? 900 : order === 'explicit end' ? 1300 : 81
      expect([top, tabScrollMemory.get(tab.id)?.scrollTop, stored]).toEqual([expected, expected, expected])
    } finally {
      stop()
      act(() => render(null, panel))
    }
  },
)
