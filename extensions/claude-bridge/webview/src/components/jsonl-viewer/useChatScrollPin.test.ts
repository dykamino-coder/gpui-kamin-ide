import { afterEach, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => ({ effects: [] as Array<() => unknown>, observe: () => {}, scroll: () => {}, on: {} as Record<string, (e?: any) => void> }))
vi.mock('preact/hooks', () => ({
  useRef: (current: unknown) => ({ current }),
  useEffect: (effect: () => unknown) => harness.effects.push(effect),
  useLayoutEffect: (effect: () => unknown) => harness.effects.push(effect),
}))
vi.mock('../../signals/tabs', () => ({ activeTabId: { value: 'tab' } }))
vi.mock('../../signals/ui', () => ({ chatAtBottom: { value: true } }))
vi.mock('../../signals/scroll-memory', () => {
  const tabScrollMemory = new Map()
  return { tabScrollMemory, rememberScroll: (id: string, place: unknown) => tabScrollMemory.set(id, place) }
})
import { useChatScrollPin } from './useChatScrollPin'
import { chatAtBottom } from '../../signals/ui'
import { tabScrollMemory } from '../../signals/scroll-memory'

afterEach(() => { harness.effects = []; harness.on = {}; tabScrollMemory.clear(); vi.unstubAllGlobals() })
const WINDOW = { addEventListener() {}, removeEventListener() {} }
function listen(name: string, callback: (e?: any) => void): void {
  harness.on[name] = callback
  if (name === 'scroll') harness.scroll = callback
}

it.each([false, true])('measures only visible rows before the first frame (pending receipt: %s)', (pending) => {
  vi.stubGlobal('window', WINDOW)
  vi.stubGlobal('requestAnimationFrame', () => 1)
  const height = vi.fn(() => 900)
  const host = {
    scrollTop: 0, get scrollHeight() { return height() }, clientHeight: 500,
    addEventListener: listen, removeEventListener() {},
  }
  const hook = useChatScrollPin('tab', [])
  hook.containerRef.current = { closest: () => host, querySelectorAll: () => pending ? [{}] : [] } as unknown as HTMLDivElement
  for (const effect of harness.effects) effect()
  expect(height.mock.calls.length > 0).toBe(pending)
  expect(host.scrollTop).toBe(pending ? 400 : 0)
})

it('asks for an older page when a late fold leaves no scroll range', () => {
  const frames: Array<() => void> = []
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb))
  vi.stubGlobal('window', WINDOW)
  const host = {
    scrollTop: 0, scrollHeight: 832, clientHeight: 832,
    addEventListener: listen, removeEventListener() {},
  }
  const load = vi.fn()
  const hook = useChatScrollPin('tab', [1], load)
  hook.containerRef.current = { closest: () => host, querySelectorAll: () => [] } as unknown as HTMLDivElement
  for (const effect of harness.effects) effect()
  while (frames.length) frames.shift()!()
  host.scrollTop = 0
  harness.on.wheel!({ deltaY: 2 })
  expect(load).not.toHaveBeenCalled()
  harness.on.wheel!({ deltaY: -20 })
  expect(load).toHaveBeenCalledWith(true)
  harness.on.keydown!({ key: 'PageUp' })
  expect(load).toHaveBeenCalledTimes(2)
  host.clientHeight = 0
  harness.on.wheel!({ deltaY: -20 })
  expect(load).toHaveBeenCalledTimes(2)
})

it('releases the pin on the first upward scroll after a no-op bottom snap', () => {
  const frames: Array<() => void> = []
  const flush = () => { for (let n = 0; n < 20 && frames.length; n++) frames.shift()!() }
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => { frames.push(callback); return frames.length })
  vi.stubGlobal('window', WINDOW)
  vi.stubGlobal('MutationObserver', class {
    constructor(callback: () => void) { harness.observe = callback }
    observe() {}
    disconnect() {}
  })
  let top = 1500
  const host = {
    get scrollTop() { return top },
    set scrollTop(value: number) { top = Math.min(1500, Math.max(0, value)) },
    scrollHeight: 2000, clientHeight: 500,
    addEventListener: listen,
    removeEventListener() {},
  }
  const hook = useChatScrollPin('tab', [1])
  hook.containerRef.current = { closest: () => host, querySelectorAll: () => [] } as unknown as HTMLDivElement
  for (const effect of harness.effects) effect()
  flush()
  // A new streaming row shifts the browser anchor before the queued snap.
  // The resulting gap exceeds the bottom band without any reader input.
  harness.observe()
  host.scrollTop = 1412
  harness.scroll()
  flush()
  expect(host.scrollTop).toBe(1500)
  expect(chatAtBottom.value).toBe(true)
  // Already at bottom: the browser emits NO scroll event for these snaps.
  harness.observe(); flush()
  host.scrollTop = 1050
  harness.scroll()
  expect(chatAtBottom.value).toBe(false)
  // A late streamed block or widget mutation must leave the reader in place.
  harness.observe(); flush()
  expect(host.scrollTop).toBe(1050)
  host.scrollTop = 1500; harness.scroll()
  expect(chatAtBottom.value).toBe(true)
})

it('follows the shrinking viewport on attachment drop only while pinned', () => {
  const frames: Array<() => void> = []
  const flush = () => { while (frames.length) frames.shift()!() }
  vi.stubGlobal('cancelAnimationFrame', () => {})
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb))
  vi.stubGlobal('window', WINDOW)
  const observe = vi.fn()
  const disconnect = vi.fn()
  let resize!: () => void
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback }
    observe = observe
    disconnect = disconnect
  })
  let top = 1500
  const host = {
    get scrollTop() { return top },
    set scrollTop(value: number) { top = Math.min(this.scrollHeight - this.clientHeight, value) },
    scrollHeight: 2000, clientHeight: 500,
    addEventListener: listen, removeEventListener() {},
  }
  const hook = useChatScrollPin('tab', [1])
  hook.containerRef.current = { closest: () => host, querySelectorAll: () => [] } as unknown as HTMLDivElement
  const cleanup = harness.effects.map(effect => effect())
  flush()
  expect(observe).toHaveBeenCalledWith(host)
  host.clientHeight -= 69
  resize(); flush()
  expect(top).toBe(1569)
  harness.on.wheel!({ deltaY: -20 })
  host.scrollTop -= 20
  harness.scroll()
  host.clientHeight -= 69
  resize(); flush()
  expect(top).toBe(1549)
  for (const close of cleanup) if (typeof close === 'function') close()
  expect(disconnect).toHaveBeenCalledOnce()
})

it('preserves the browser anchor when prepended content has estimated offscreen heights', () => {
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('window', WINDOW)
  vi.stubGlobal('MutationObserver', class {
    constructor(callback: () => void) { harness.observe = callback }
    observe() {}
    disconnect() {}
  })
  const host = {
    scrollTop: 900, scrollHeight: 2000, clientHeight: 500,
    addEventListener: listen,
    removeEventListener() {},
  }
  const loadOlder = vi.fn()
  const hook = useChatScrollPin('tab', [1], loadOlder)
  hook.containerRef.current = { closest: () => host, querySelectorAll: () => [] } as unknown as HTMLDivElement
  // Attach the scroll observer; tab restoration is deliberately still pending.
  // Complete restoration first through its two animation frames.
  const frames: Array<() => void> = []
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => { frames.push(callback); return frames.length })
  for (const effect of harness.effects) effect()
  for (let n = 0; n < 10 && frames.length; n++) frames.shift()!()
  host.scrollTop = 1200; harness.scroll()
  host.scrollTop = 250; harness.scroll()
  expect(loadOlder).toHaveBeenCalledOnce()
  // Chromium already preserved the visible row. Total scrollHeight also
  // includes estimates that change as content-visibility lays out new rows.
  host.scrollHeight = 4000
  host.scrollTop = 1900
  harness.observe()
  expect(host.scrollTop).toBe(1900)
})

it('BR-16: a 30px wheel scroll-up inside the bottom band stays put while text streams in', () => {
  const frames: Array<() => void> = []
  const flush = () => { for (let n = 0; n < 20 && frames.length; n++) frames.shift()!() }
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => { frames.push(callback); return frames.length })
  vi.stubGlobal('window', WINDOW)
  vi.stubGlobal('MutationObserver', class {
    constructor(callback: () => void) { harness.observe = callback }
    observe() {}
    disconnect() {}
  })
  let top = 1500
  const host = {
    get scrollTop() { return top },
    set scrollTop(value: number) { top = Math.min(1500, Math.max(0, value)) },
    scrollHeight: 2000, clientHeight: 500,
    addEventListener: listen,
    removeEventListener() {},
  }
  const hook = useChatScrollPin('tab', [1])
  hook.containerRef.current = { closest: () => host, querySelectorAll: () => [] } as unknown as HTMLDivElement
  for (const effect of harness.effects) effect()
  flush()
  // Layout jitter: a few px up with no input keeps following the bottom.
  host.scrollTop = 1496; harness.scroll()
  expect(chatAtBottom.value).toBe(true)
  harness.observe(); flush()
  expect(host.scrollTop).toBe(1500)
  // The reader wheels up 30px while a snap is pending, still inside the band.
  harness.observe()
  harness.on.wheel!({ deltaY: -30 })
  host.scrollTop = 1470; harness.scroll()
  expect(chatAtBottom.value).toBe(false)
  // The next streamed word must not snap them back down.
  harness.observe(); flush()
  expect(host.scrollTop).toBe(1470)
  // A scroll event with no movement keeps the reader where they are.
  harness.scroll()
  expect(chatAtBottom.value).toBe(false)
  // Wheeling back down into the band re-arms following.
  harness.on.wheel!({ deltaY: 20 })
  host.scrollTop = 1490; harness.scroll()
  expect(chatAtBottom.value).toBe(true)
  harness.observe(); flush()
  expect(host.scrollTop).toBe(1500)
})

it('BR-16: PageUp and a scrollbar drag are the reader scrolling up too', () => {
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('window', WINDOW)
  vi.stubGlobal('MutationObserver', class { observe() {} disconnect() {} })
  let top = 1500
  const host: any = {
    get scrollTop() { return top },
    set scrollTop(value: number) { top = Math.min(1500, Math.max(0, value)) },
    scrollHeight: 2000, clientHeight: 500,
    addEventListener: listen,
    removeEventListener() {},
  }
  const hook = useChatScrollPin('tab', [1])
  hook.containerRef.current = { closest: () => host, querySelectorAll: () => [] } as unknown as HTMLDivElement
  for (const effect of harness.effects) effect()
  harness.scroll() // lands at the bottom
  harness.on.keydown!({ key: 'PageUp', shiftKey: false })
  host.scrollTop = 1450; harness.scroll()
  expect(chatAtBottom.value).toBe(false)
  host.scrollTop = 1500; harness.scroll()
  expect(chatAtBottom.value).toBe(true)
  harness.on.pointerdown!({ target: host })
  host.scrollTop = 1460; harness.scroll()
  expect(chatAtBottom.value).toBe(false)
})
