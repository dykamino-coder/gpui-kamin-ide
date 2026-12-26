import { afterEach, expect, it, vi } from 'vitest'

// Same hook harness as useChatScrollPin.view.test.ts: a second call is a re-render.
const harness = vi.hoisted(() => ({ effects: [] as Array<() => unknown>, refs: [] as Array<{ current: unknown }>, deps: [] as Array<unknown[] | undefined>, slot: 0, fx: 0, scroll: () => {} }))
vi.mock('preact/hooks', () => {
  const useEffect = (effect: () => unknown, deps?: unknown[]) => {
    const i = harness.fx++, old = harness.deps[i]
    if (i in harness.deps && deps && old && deps.every((d, n) => Object.is(d, old[n]))) return
    harness.deps[i] = deps
    harness.effects.push(effect)
  }
  return { useRef: (current: unknown) => (harness.refs[harness.slot++] ??= { current }), useEffect, useLayoutEffect: useEffect }
})
vi.mock('../../signals/tabs', () => ({ activeTabId: { value: 'a' } }))
vi.mock('../../signals/ui', () => ({ chatAtBottom: { value: true } }))
vi.mock('../../signals/scroll-memory', () => {
  const tabScrollMemory = new Map()
  return { tabScrollMemory, rememberScroll: (id: string, place: unknown) => tabScrollMemory.set(id, place) }
})
import { useChatScrollPin } from './useChatScrollPin'
import { tabScrollMemory } from '../../signals/scroll-memory'
import { activeTabId } from '../../signals/tabs'
import { anchorWindowCap, restoreAnchor, rowKey } from './scroll-anchor'

afterEach(() => { harness.effects = []; harness.refs = []; harness.deps = []; vi.unstubAllGlobals() })

it('returning to a long chat puts the row the reader was on back in place, not the old pixel offset', () => {
  const frames: Array<() => void> = []
  const flush = () => { for (let n = 0; n < 20 && frames.length; n++) frames.shift()!() }
  vi.stubGlobal('cancelAnimationFrame', () => {})
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => { frames.push(callback); return frames.length })
  vi.stubGlobal('window', {})
  vi.stubGlobal('MutationObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('performance', { now: () => 0 })
  let top = 0
  // Rows of 100px; `first` is the first row drawn (the window above it is not mounted).
  let first = 0
  const ROWS = 50
  const host = {
    get scrollTop() { return top },
    set scrollTop(value: number) { top = Math.min(this.scrollHeight - this.clientHeight, Math.max(0, value)) },
    get scrollHeight() { return (ROWS - first) * 100 },
    clientHeight: 500,
    getBoundingClientRect: () => ({ top: 0, bottom: 500 }),
    addEventListener: (name: string, callback: () => void) => { if (name === 'scroll') harness.scroll = callback },
    removeEventListener() {},
  }
  const read = vi.fn()
  const row = (i: number) => ({
    getAttribute: (attr: string) => attr === 'data-history-index' ? String(i) : attr === 'data-history-end' ? 'end' : 'row-' + i,
    getBoundingClientRect: () => ({ top: (i - first) * 100 - top, bottom: (i - first + 1) * 100 - top }),
  })
  const container = {
    closest: () => host,
    querySelectorAll: vi.fn(() => Array.from({ length: ROWS - first }, (_, n) => row(first + n))),
  }
  const render = (tab: string) => {
    ;(activeTabId as { value: string }).value = tab
    harness.slot = 0; harness.fx = 0; harness.effects = []
    const hook = useChatScrollPin(tab, [1], undefined, '|')
    hook.reader.current = read
    hook.containerRef.current = container as unknown as HTMLDivElement
    for (const effect of harness.effects) effect()
    flush()
  }
  render('a')
  expect(host.scrollTop).toBe(4500)
  // The reader scrolls up to row 12, 30px into it.
  container.querySelectorAll.mockClear()
  host.scrollTop = 1230; harness.scroll()
  const below = [13, 14, 15].map((i) => ({ key: `row-${i}`, offset: (i - 12) * 100 - 30 }))
  const anchor = { key: 'row-12', offset: -30, below }
  expect(container.querySelectorAll).toHaveBeenCalledTimes(1)
  expect(read).toHaveBeenCalledWith(expect.objectContaining({ anchor, index: 12, historyEnd: 'end' }), false)
  // An index is local to a render, so only the stable key and offset can survive replay.
  expect(tabScrollMemory.get('a')).toEqual({ scrollTop: 1230, atBottom: false, anchor })
  render('b')
  // Back in A the window is drawn from row 10 (the earlier rows were let go).
  first = 10
  render('a')
  expect(host.scrollTop, 'row 12 is 30px above the top again').toBe(230)
})

it('the window drawn on return reaches back to the anchored row', () => {
  const entries = Array.from({ length: 1000 }, (_, i) => ({ uuid: `u${i}` }))
  expect(rowKey(entries[700]!)).toBe('u700')
  expect(anchorWindowCap(entries, 'u700', 150)).toBeGreaterThanOrEqual(300)
  expect(anchorWindowCap(entries, 'gone', 150)).toBe(150)
  // A folded turn's row and a tool burst are found by the first row they hold.
  expect(anchorWindowCap(entries, 'steps-u700', 150)).toBe(anchorWindowCap(entries, 'u700', 150))
  expect(anchorWindowCap(entries, 'steps-tool-group-u700', 150)).toBe(anchorWindowCap(entries, 'u700', 150))
})

/** Drawn rows that stand for 80px each until they are laid out, on a screen of 500px. */
function guessed(real: number[]) {
  const near = new Set<number>()
  let scrollTop = 0
  const height = (i: number) => near.has(i) ? real[i]! : 80
  const rows = real.map((_, i) => ({
    getAttribute: () => `row-${i}`,
    setAttribute: () => { near.add(i) },
    getBoundingClientRect: () => {
      const top = real.slice(0, i).reduce((sum, _, n) => sum + height(n), 0) - scrollTop
      return { top, bottom: top + height(i) }
    },
  }))
  const host = { get scrollTop() { return scrollTop }, set scrollTop(top) { scrollTop = top }, getBoundingClientRect: () => ({ top: 0, bottom: 500 }) }
  return { near, rows, host, container: { querySelectorAll: () => rows } }
}

it('lays out the rows above the place that stand on the screen, and none above them', () => {
  const { near, rows, host, container } = guessed([700, 30, 30, 400, 400, 400])
  host.scrollTop = 0
  expect(restoreAnchor(host, container, { key: 'row-3', offset: 50 })).toBe(true)
  expect(rows[3]!.getBoundingClientRect().top).toBe(50)
  expect([...near].sort()).toEqual([1, 2, 3, 4, 5])
})

it('measures the place in rows that are laid out: a guessed height puts the line being read past its row', () => {
  // The first row is three screens tall.
  const real = [1500, 40, 40, 300, ...Array.from({ length: 8 }, () => 300)]
  const { near, rows, host, container } = guessed(real)
  expect(restoreAnchor(host, container, { key: 'row-0', offset: -1200 })).toBe(true)
  expect(rows[0]!.getBoundingClientRect()).toEqual({ top: -1200, bottom: 300 })
  // The screen is filled with real rows, and no more of them are laid out than that takes.
  expect(near.has(3)).toBe(true)
  expect(near.size).toBeLessThan(real.length)
})

it('keeps the place by the row below when an older page renames the folded turn at the top', () => {
  const drawn = [['steps-older', 0], ['answer', 420]] as const
  const rows = { querySelectorAll: () => drawn.map(([key, top]) => ({
    getAttribute: () => key, getBoundingClientRect: () => ({ top, bottom: top + 100 }),
  })) }
  const host = { scrollTop: 0, getBoundingClientRect: () => ({ top: 0, bottom: 500 }) }
  expect(restoreAnchor(host, rows, { key: 'steps-first', offset: 12, below: [{ key: 'answer', offset: 54 }] })).toBe(true)
  expect(host.scrollTop).toBe(366)
  expect(restoreAnchor(host, rows, { key: 'steps-first', offset: 12 }), 'nothing of it is drawn').toBe(false)
})
