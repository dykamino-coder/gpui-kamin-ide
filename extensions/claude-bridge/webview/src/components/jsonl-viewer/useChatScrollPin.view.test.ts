import { afterEach, expect, it, vi } from 'vitest'

// A second call of the hook is a re-render: refs keep their slot, and an effect
// runs again only when its dependencies changed.
const harness = vi.hoisted(() => ({ effects: [] as Array<() => unknown>, refs: [] as Array<{ current: unknown }>, deps: [] as Array<unknown[] | undefined>, slot: 0, fx: 0, scroll: () => {} }))
vi.mock('preact/hooks', () => {
  const useEffect = (effect: () => unknown, deps?: unknown[]) => {
    const i = harness.fx++, old = harness.deps[i]
    if (i in harness.deps && deps && old && deps.every((d, n) => Object.is(d, old[n]))) return
    harness.deps[i] = deps
    harness.effects.push(effect)
  }
  return {
    useRef: (current: unknown) => (harness.refs[harness.slot++] ??= { current }),
    useEffect,
    useLayoutEffect: useEffect,
  }
})
vi.mock('../../signals/tabs', () => ({ activeTabId: { value: 'tab' } }))
vi.mock('../../signals/ui', () => ({ chatAtBottom: { value: true } }))
vi.mock('../../signals/scroll-memory', () => {
  const tabScrollMemory = new Map()
  return { tabScrollMemory, rememberScroll: (id: string, place: unknown) => tabScrollMemory.set(id, place) }
})
import { useChatScrollPin } from './useChatScrollPin'
import { chatAtBottom } from '../../signals/ui'

import { tabScrollMemory } from '../../signals/scroll-memory'

afterEach(() => {
  harness.effects = []
  harness.refs = []
  harness.deps = []
  tabScrollMemory.clear()
  chatAtBottom.value = true
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('follows the end again when another segment of the same tab is opened (INC-2026-0104)', () => {
  const frames: Array<() => void> = []
  const flush = () => { for (let n = 0; n < 20 && frames.length; n++) frames.shift()!() }
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => { frames.push(callback); return frames.length })
  vi.stubGlobal('window', {})
  vi.stubGlobal('MutationObserver', class { observe() {} disconnect() {} })
  let top = 0
  const host = {
    get scrollTop() { return top },
    set scrollTop(value: number) { top = Math.min(this.scrollHeight - this.clientHeight, Math.max(0, value)) },
    scrollHeight: 2000, clientHeight: 500,
    addEventListener: (name: string, callback: () => void) => { if (name === 'scroll') harness.scroll = callback },
    removeEventListener() {},
  }
  const render = (entries: number[], view: string) => {
    harness.slot = 0; harness.fx = 0; harness.effects = []
    const hook = useChatScrollPin('tab', entries, undefined, view)
    hook.containerRef.current = { closest: () => host, querySelectorAll: () => [] } as unknown as HTMLDivElement
    for (const effect of harness.effects) effect()
    flush()
  }
  render([1], 'past|')
  expect(host.scrollTop).toBe(1500)
  // The reader scrolls to the start of the past segment: the pin is released.
  host.scrollTop = 0; harness.scroll()
  expect(chatAtBottom.value).toBe(false)
  // Same segment, new rows: the reader stays where they are.
  render([1, 2], 'past|')
  expect(host.scrollTop).toBe(0)
  // Back to Current: the view lands at the end and follows new messages.
  render([3], '|')
  expect(chatAtBottom.value).toBe(true)
  expect(host.scrollTop).toBe(1500)
  host.scrollHeight = 3000
  render([3, 4], '|')
  expect(host.scrollTop).toBe(2500)
})

it('does not mistake the previous archive wheel for input on the new page', () => {
  const frames: Array<() => void> = []
  const flush = () => { while (frames.length) frames.shift()!() }
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb))
  vi.stubGlobal('window', {})
  const listeners: Record<string, (event?: unknown) => void> = {}
  let top = 0
  const host = {
    get scrollTop() { return top },
    set scrollTop(value: number) { top = Math.min(this.scrollHeight - this.clientHeight, value) },
    scrollHeight: 2000, clientHeight: 500,
    addEventListener(name: string, fn: () => void) { listeners[name] = fn },
    removeEventListener() {},
  }
  const render = (view: string) => {
    harness.slot = 0; harness.fx = 0; harness.effects = []
    const hook = useChatScrollPin('tab', [view], undefined, view)
    hook.containerRef.current = { closest: () => host, querySelectorAll: () => [] } as unknown as HTMLDivElement
    for (const effect of harness.effects) effect()
  }
  render('archive-a'); flush()
  listeners.wheel!({ deltaY: -500 })
  top = 950; listeners.scroll!()
  expect(chatAtBottom.value).toBe(false)
  // The replacement window shrinks before the queued bottom snap runs.
  render('archive-b')
  top = 680; listeners.scroll!(); flush()
  expect(top).toBe(1500)
  expect(chatAtBottom.value).toBe(true)
  // Fresh input on the new page must still beat a queued snap.
  render('archive-c')
  listeners.wheel!({ deltaY: -150 })
  top = 1350; listeners.scroll!(); flush()
  expect(top).toBe(1350)
  expect(chatAtBottom.value).toBe(false)
})

it.each([false, true])('releases the scroll callback on unmount (replaced: %s)', (replaced) => {
  const page: { __scrollChatToBottom?: () => void } = {}
  vi.stubGlobal('window', page)
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  harness.slot = 0
  harness.fx = 0
  const hook = useChatScrollPin('tab', [1])
  const host = { closest: () => host, addEventListener() {}, removeEventListener() {} }
  hook.containerRef.current = host as unknown as HTMLDivElement
  const cleanups = harness.effects.map(effect => effect())
  expect(page.__scrollChatToBottom).toBeTypeOf('function')
  const next = vi.fn()
  if (replaced) page.__scrollChatToBottom = next
  for (const cleanup of cleanups) if (typeof cleanup === 'function') cleanup()
  expect(page.__scrollChatToBottom).toBe(replaced ? next : undefined)
})

function liveFollow(reduced = false) {
  const frames = new Map<number, FrameRequestCallback>()
  let now = 0, next = 0, top = 0
  const events: Record<string, (event?: unknown) => void> = {}
  vi.stubGlobal('window', { matchMedia: () => ({ matches: reduced }) })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++next, callback)
    return next
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const host = {
    scrollHeight: 1200, clientHeight: 500, style: { overflowAnchor: '' },
    get scrollTop() { return top },
    set scrollTop(y: number) { top = Math.min(y, host.scrollHeight - host.clientHeight) },
    addEventListener(name: string, callback: () => void) { events[name] = callback },
    removeEventListener() {},
  }
  const cleanup: Array<() => void> = []
  function render() {
    harness.slot = 0
    harness.fx = 0
    harness.effects = []
    const hook = useChatScrollPin('tab', [{}])
    hook.containerRef.current = { closest: () => host, querySelectorAll: () => [] } as unknown as HTMLDivElement
    for (const effect of harness.effects) {
      const undo = effect()
      if (typeof undo === 'function') cleanup.push(() => undo())
    }
  }
  function tick(ms: number) {
    now = ms
    const work = [...frames.values()]
    frames.clear()
    for (const next of work) next(now)
  }
  render()
  tick(0)
  tick(16)
  tick(32)
  expect(top).toBe(700)
  return { host, events, frames, render, tick, unmount: () => cleanup.forEach(fn => fn()) }
}

it('keeps following after a quick return to the end shrinks the virtual window', () => {
  const f = liveFollow()
  f.events.wheel!({ deltaY: -500 })
  f.host.scrollTop = 200
  f.events.scroll!()
  expect(chatAtBottom.value).toBe(false)
  f.events.wheel!({ deltaY: 1000 })
  f.host.scrollTop = 700
  f.events.scroll!()
  // Dropping offscreen rows clamps scrollTop inside the last up-intent window.
  f.host.scrollHeight -= 300
  f.host.scrollTop = 400
  f.events.scroll!()
  expect(chatAtBottom.value).toBe(true)
  f.host.scrollHeight += 60
  f.render()
  f.tick(260)
  expect(f.host.scrollTop).toBe(460)
  f.unmount()
})

it('follows a reply that grows on every frame with one scroll per frame and no backlog', () => {
  const f = liveFollow()
  for (let i = 1; i <= 6; i++) {
    const before = f.host.scrollTop
    f.host.scrollHeight += 30
    f.render()
    f.render()
    expect(f.frames.size).toBe(1)
    f.tick(32 + i * 16)
    expect(f.host.scrollTop).toBeGreaterThan(before)
    // Only the first line, after a pause, is eased.
    if (i > 1) expect(f.host.scrollTop).toBe(700 + 30 * i)
  }
  expect(f.host.scrollTop).toBe(880)
  expect(f.frames.size).toBe(0)
})

it('leaves the reader in place when input interrupts motion and drops pending work on unmount', () => {
  const f = liveFollow()
  expect(f.host.style.overflowAnchor).toBe('none') // pinned: only the motion moves the panel
  f.tick(1000) // a pause: the next line is eased
  f.host.scrollHeight += 60
  f.render()
  f.tick(1016)
  expect(f.host.scrollTop).toBeGreaterThan(700)
  expect(f.host.scrollTop).toBeLessThan(760)
  f.events.wheel!({ deltaY: -20 })
  f.host.scrollTop -= 20
  const position = f.host.scrollTop
  f.events.scroll!()
  f.tick(1240)
  expect(f.host.scrollTop).toBe(position)
  expect(chatAtBottom.value).toBe(false)
  expect(f.host.style.overflowAnchor).toBe('') // reading: only the browser does
  f.host.scrollTop = 760
  f.events.scroll!()
  f.host.scrollHeight += 45
  f.render()
  f.unmount()
  expect(f.frames.size).toBe(0)
})

it.each([true, false])('positions replay immediately and respects reduced motion (%s)', reduced => {
  const f = liveFollow(reduced)
  f.host.scrollHeight += reduced ? 100 : 1200
  f.render()
  f.tick(48)
  expect(f.host.scrollTop).toBe(f.host.scrollHeight - 500)
})
