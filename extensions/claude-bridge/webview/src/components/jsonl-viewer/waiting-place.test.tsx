// @vitest-environment jsdom
// A chat whose reader was above the held rows stands at its end until that part is
// read. It is not a reader at the end: the store would let go of what comes.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { appendJsonlEntries, clearJsonlEntries, getJsonlEntries, getJsonlGeneration } from '../../signals/jsonl'
import { placeOnTheWay } from '../../signals/restored-places'
import { restorePlaces, save, tabScrollMemory } from '../../signals/scroll-memory'
import { activeTabId, tabs } from '../../signals/tabs'
import { chatAtBottom } from '../../signals/ui'
import type { JsonlEntryData } from '../../types/jsonl'
import { useReachedPlace } from './reach-place'
import { useChatScrollPin } from './useChatScrollPin'
import { useFilledViewport } from './useFilledViewport'

vi.mock('../../lib/webview-api', () => ({ vscodeApi: { getState: () => ({}), setState: vi.fn() } }))

const TAB = 'T'
const rows = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => ({
  type: 'user', uuid: `r${from + i}`, _pos: (from + i) * 10, _posEnd: (from + i) * 10 + 10, message: { role: 'user', content: 'x' },
})) as unknown as JsonlEntryData[]

afterEach(() => {
  save()
  clearJsonlEntries(TAB)
  tabScrollMemory.clear()
  tabs.value = []
  activeTabId.value = null
  vi.unstubAllGlobals()
})

it('does not take the chat for one read at its end while the place is on its way', () => {
  const panel = document.createElement('div')
  panel.className = 'chat-panel'
  let top = 0
  Object.defineProperties(panel, {
    scrollHeight: { value: 1800 },
    clientHeight: { value: 500 },
    scrollTop: { get: () => top, set: (n: number) => { top = Math.min(1300, Math.max(0, n)) } },
  })
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => frames.push(run))
  vi.stubGlobal('cancelAnimationFrame', () => {})
  let answer: ((tab: string, page: object) => void) | undefined
  const bridge = {
    onOlderPage: (cb: typeof answer) => { answer = cb; return () => { answer = undefined } },
    loadOlderPage: vi.fn(),
  }
  const onNearTop = () => {}
  function Chat({ held }: { held: number }) {
    const entries = getJsonlEntries(TAB)
    useReachedPlace({ bridge: bridge as unknown as KaminBridgeApi, tab: TAB, hasRows: held > 0, archived: false, generation: getJsonlGeneration(TAB) })
    const { containerRef } = useChatScrollPin(TAB, entries)
    useFilledViewport(containerRef, true, onNearTop, [entries])
    return <div ref={containerRef} />
  }
  tabs.value = [{ id: TAB }] as typeof tabs.value
  activeTabId.value = TAB
  appendJsonlEntries(TAB, rows(800, 1000))
  restorePlaces([[TAB, { scrollTop: 5000, atBottom: false, changedAt: 1, anchor: { key: 'r500', offset: -8, span: [5000, 5480] } }]])
  const place = tabScrollMemory.get(TAB)
  try {
    act(() => render(<Chat held={200} />, panel))
    for (let i = 0; i < 6; i++) {
      expect(top).toBe(1300)
      panel.dispatchEvent(new Event('scroll'))
      act(() => { for (const run of frames.splice(0)) run(performance.now()) })
    }
    expect(placeOnTheWay(TAB)).toBe(true)
    expect(chatAtBottom.peek()).toBe(false)
    expect(tabScrollMemory.get(TAB)).toBe(place)
    act(() => answer?.(TAB, { beforePos: 5480, nextPos: 3480, records: rows(348, 548) }))
    expect(getJsonlEntries(TAB)).toHaveLength(400)
    expect(placeOnTheWay(TAB)).toBe(false)
  } finally {
    act(() => render(null, panel))
  }
})