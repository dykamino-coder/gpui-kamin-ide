import { afterEach, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => ({ effects: [] as Array<() => unknown> }))
vi.mock('preact/hooks', () => ({
  useRef: (current: unknown) => ({ current }),
  useEffect: (effect: () => unknown) => harness.effects.push(effect),
  useLayoutEffect: (effect: () => unknown) => harness.effects.push(effect),
}))
vi.mock('../../signals/tabs', () => ({ activeTabId: { value: 'tab' } }))
vi.mock('../../signals/ui', () => ({ chatAtBottom: { value: true } }))
vi.mock('../../signals/scroll-memory', () => ({ tabScrollMemory: new Map(), rememberScroll() {} }))
import { useChatScrollPin } from './useChatScrollPin'

afterEach(() => { vi.unstubAllGlobals() })

// The next chat can have a taller header, a taller field, or both.
it.each([['header', 32, 1457], ['field', 0, 1425]])('keeps the held chat still when the next chat has a taller %s', (_, down, scrollTop) => {
  let now = 1000
  let resized = () => {}
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) })
  vi.stubGlobal('performance', { now: () => now })
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => frames.push(fn))
  vi.stubGlobal('ResizeObserver', class {
    constructor(fn: () => void) { resized = fn }
    observe() {}
    disconnect() {}
  })
  let top = 56
  harness.effects.length = 0
  const host = {
    getBoundingClientRect: () => ({ top, bottom: top + host.clientHeight }),
    scrollTop: 0, scrollHeight: 2000, clientHeight: 575,
    addEventListener() {}, removeEventListener() {},
  }
  const hook = useChatScrollPin('tab', [])
  const list = { inert: false, closest: () => host, querySelectorAll: () => [{ getBoundingClientRect: () => ({ top: 0, bottom: 2000 }) }] }
  hook.containerRef.current = list as unknown as HTMLDivElement
  for (const effect of harness.effects) effect()
  for (let i = 0; i < 6; i++) for (const frame of frames.splice(0)) frame(now)
  expect(host.scrollTop).toBe(1425)
  resized()
  now += 700
  list.inert = true
  top += down
  host.clientHeight = 543
  resized()
  for (let i = 0; i < 6; i++) for (const frame of frames.splice(0)) frame(now)
  expect(host.scrollTop).toBe(scrollTop)
})
