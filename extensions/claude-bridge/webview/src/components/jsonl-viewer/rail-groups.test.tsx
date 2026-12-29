// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const bridge = vi.hoisted(() => ({ loadSegment: vi.fn(), requestJsonlReplay: vi.fn(), reconnectTab: vi.fn() }))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridge }))
const labels = vi.hoisted(() => ({ made: 0 }))
vi.mock('./rail-labels', async (original) => {
  const real = await original<typeof import('./rail-labels')>()
  return {
    partLabel: (...args: Parameters<typeof real.partLabel>) => (labels.made++, real.partLabel(...args)),
    groupLabel: (...args: Parameters<typeof real.groupLabel>) => (labels.made++, real.groupLabel(...args)),
  }
})

import { segmentIndexByTab } from '../../signals/all-segments'
import { activeTabId } from '../../signals/tabs'
import { ConversationSegmentTabs } from './ConversationSegmentTabs'
import { readingSegment } from './history-window'
import { railGroupCount } from './rail-groups'

const root = document.createElement('div')
const stamp = (n: number) => new Date(Date.UTC(2026, 0, 1 + n)).toISOString()
/** A conversation of `parts` parts; the newest holds `newest` messages, each other one 3. */
const history = (parts: number, newest = 1, tab = 'tab') => act(() => {
  segmentIndexByTab.value = new Map([[tab, {
    boundaries: Array.from({ length: parts - 1 }, (_, i) => ({ ts: stamp(i + 1) })),
    counts: [...Array<number>(parts - 1).fill(3), newest],
  }]])
})
/** The person reads part `n` (from 1). */
const read = (n: number) => act(() => { readingSegment.value = { tab: 'tab', toTs: stamp(n) } })
const heads = () => [...root.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')]
const marks = () => [...root.querySelectorAll<HTMLButtonElement>('button[data-seg-key]')]
const open = () => heads().map((head) => head.getAttribute('aria-expanded') === 'true')
const click = (button: HTMLButtonElement) => act(() => button.click())

beforeEach(() => {
  document.body.append(root)
  activeTabId.value = 'tab'
  act(() => render(<ConversationSegmentTabs />, root))
})
afterEach(() => {
  act(() => render(null, root))
  readingSegment.value = null
  segmentIndexByTab.value = new Map()
  root.remove()
})

describe('the rail of a long conversation', () => {
  it.each([[2, 0], [20, 0], [21, 1], [29, 1], [30, 2], [100, 9], [600, 59]])('%i parts: %i groups', (parts, groups) => {
    expect(railGroupCount(parts)).toBe(groups)
    history(parts)
    expect(heads()).toHaveLength(groups)
    expect(marks()).toHaveLength(parts - groups * 10)
  })

  it('says what is in a group, and shows its parts until the second click', () => {
    history(40)
    expect(heads()[0]!.dataset.tooltip).toMatch(/^Conversations 1–10 · 30 messages\nuntil /)
    expect(heads()[1]!.getAttribute('aria-label')).toMatch(/^Conversations 11–20 · 30 messages\nfrom /)
    click(heads()[1]!)
    expect(open()).toEqual([false, true, false])
    expect(marks()[0]!.getAttribute('aria-label')).toMatch(/^Conversation 11 · from /)
    expect(marks()).toHaveLength(20)
    click(heads()[1]!)
    expect(open()).toEqual([false, false, false])
  })

  it('opens the group of the part being read and closes it after', () => {
    history(40)
    read(15)
    expect(open()).toEqual([false, true, false])
    expect(root.querySelector('[aria-current]')!.getAttribute('aria-label')).toMatch(/^Conversation 15 /)
    read(25)
    expect(open()).toEqual([false, false, true])
    act(() => { readingSegment.value = null })
    expect(open()).toEqual([false, false, false])
    expect(root.querySelector('[aria-current]')!.getAttribute('aria-label')).toMatch(/^Current/)
  })

  it('closes the open group when another one opens', () => {
    history(40)
    click(heads()[0]!)
    click(heads()[2]!)
    expect(open()).toEqual([false, false, true])
    read(15)
    expect(open()).toEqual([false, true, false])
    click(heads()[0]!)
    read(16)
    expect(open()).toEqual([true, false, false])
    read(25)
    expect(open()).toEqual([false, false, true])
  })

  it('keeps a group open that the person opened from the newest part', () => {
    history(40)
    read(15)
    click(heads()[0]!)
    act(() => { readingSegment.value = null })
    expect(open()).toEqual([true, false, false])
    read(5)
    expect(open()).toEqual([true, false, false])
  })

  it('lets the person close the group being read, and opens it again on the way back', () => {
    history(40)
    read(15)
    click(heads()[1]!)
    expect(open()).toEqual([false, false, false])
    expect(heads()[1]!.getAttribute('aria-current')).toBe('true')
    read(16)
    expect(open()[1]).toBe(false)
    read(25)
    read(15)
    expect(open()).toEqual([false, true, false])
  })

  it('keeps the borders of the groups when the conversation grows', () => {
    const groups = () => [...root.querySelectorAll<HTMLElement>('[data-rail-group]')].map((group) => group.dataset.railGroup)
    history(40)
    click(heads()[1]!)
    const before = groups()
    history(49)
    expect(groups()).toEqual(before)
    history(50)
    expect(groups()).toEqual([...before, stamp(30)])
    expect(open()).toEqual([false, true, false, false])
  })

  it('draws nothing again for a message, and only two groups for a move of the reader', () => {
    history(600)
    read(15)
    labels.made = 0
    history(600, 2)
    history(600, 3)
    read(15)
    expect(labels.made).toBe(0)
    read(25)
    // The group left, the group entered and its ten parts.
    expect(labels.made).toBe(12)
  })

  it('gives the focus to a group that closes over it', () => {
    history(40)
    read(15)
    marks()[4]!.focus()
    read(25)
    expect(document.activeElement).toBe(heads()[1])
  })

  it('opens a part from a group', () => {
    history(40)
    click(heads()[1]!)
    click(marks()[2]!)
    expect(bridge.loadSegment).toHaveBeenCalledWith('tab', stamp(12), stamp(13))
    expect(open()).toEqual([false, true, false])
  })
})
