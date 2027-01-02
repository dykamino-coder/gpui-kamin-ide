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

it('keeps the held chat still when the next header takes a line back', () => {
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
  const host = {
    scrollTop: 0, scrollHeight: 2000, clientHeight: 575,
    addEventListener() {}, removeEventListener() {},
  }
  const hook = useChatScrollPin('tab', [])
  hook.containerRef.current = { inert: true, closest: () => host, querySelectorAll: () => [{ getBoundingClientRect: () => ({ top: 0, bottom: 2000 }) }] } as unknown as HTMLDivElement
  for (const effect of harness.effects) effect()
  for (let i = 0; i < 6; i++) for (const frame of frames.splice(0)) frame(now)
  expect(host.scrollTop).toBe(1425)
  now += 700
  host.clientHeight = 543
  resized()
  expect(host.scrollTop).toBe(1457)
})
