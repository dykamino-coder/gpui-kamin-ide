import { afterEach, expect, it, vi } from 'vitest'

// A second call of the hook is a re-render: refs keep their slot, and an effect
// runs again only when its dependencies changed.
const harness = vi.hoisted(() => ({
  effects: [] as Array<() => unknown>,
  refs: [] as Array<{ current: unknown }>,
  deps: [] as Array<unknown[] | undefined>,
  slot: 0,
  fx: 0,
  memory: new Map<string, unknown>(),
}))
vi.mock('preact/hooks', () => {
  const useEffect = (effect: () => unknown, deps?: unknown[]) => {
    const i = harness.fx++,
      old = harness.deps[i]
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
vi.mock('../../signals/scroll-memory', () => ({
  tabScrollMemory: harness.memory,
  rememberScroll: (id: string, value: unknown) => harness.memory.set(id, value),
}))
import { useChatScrollPin } from './useChatScrollPin'
import { chatAtBottom } from '../../signals/ui'

afterEach(() => {
  harness.effects = []
  harness.refs = []
  harness.deps = []
  harness.memory.clear()
  vi.unstubAllGlobals()
})

/** A chat of 500 px in view. `render` draws it with these rows, `on` holds its listeners. */
function openChat(saved: { scrollTop: number; atBottom?: boolean }, height: number) {
  const frames: Array<() => void> = []
  const flush = () => {
    for (let n = 0; n < 20 && frames.length; n++) frames.shift()!()
  }
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => {
    frames.push(callback)
    return frames.length
  })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} })
  let laidOut = () => {}
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        laidOut = callback
      }
      observe() {}
      disconnect() {}
    },
  )
  let grown = () => {}
  vi.stubGlobal(
    'MutationObserver',
    class {
      constructor(callback: () => void) {
        grown = callback
      }
      observe() {}
      disconnect() {}
    },
  )
  harness.memory.set('tab', { atBottom: false, anchor: null, ...saved })
  const on: Record<string, (event?: unknown) => void> = {}
  let top = 0
  const host = {
    get scrollTop() {
      return top
    },
    set scrollTop(value: number) {
      top = Math.min(this.scrollHeight - this.clientHeight, Math.max(0, value))
    },
    scrollHeight: height,
    clientHeight: 500,
    addEventListener(name: string, callback: (event?: unknown) => void) {
      on[name] = callback
    },
    removeEventListener() {},
  }
  const older = vi.fn()
  const render = (entries: number[]) => {
    harness.slot = 0
    harness.fx = 0
    harness.effects = []
    const hook = useChatScrollPin('tab', entries, older)
    hook.containerRef.current = { closest: () => host, querySelectorAll: () => [] } as unknown as HTMLDivElement
    for (const effect of harness.effects) effect()
    flush()
  }
  /** The browser moved the chat, and rows changed with it. */
  const scrolled = (to: number) => {
    host.scrollTop = to
    on.scroll!()
    grown()
    flush()
  }
  return { host, on, older, render, scrolled, laidOut: () => laidOut() }
}

// Rows are asked for by the height of the view. One that grows during the
// opening is not measured again after it: the chat stayed half empty.
it('fills a view that grows while the chat opens at its end, and none that is empty or left above it', () => {
  const asked = (saved: { scrollTop: number; atBottom?: boolean }, entries: number[]): boolean => {
    harness.refs = []
    harness.deps = []
    const { host, older, render, laidOut } = openChat(saved, 500)
    vi.stubGlobal('requestAnimationFrame', () => 1) // it is still opening
    host.scrollHeight = 1250
    render(entries)
    older.mockClear()
    host.clientHeight = host.scrollHeight = 2400
    laidOut()
    return older.mock.calls.length > 0
  }
  expect(asked({ scrollTop: 0, atBottom: true }, [1, 2, 3])).toBe(true)
  expect(asked({ scrollTop: 0, atBottom: true }, [])).toBe(false)
  expect(asked({ scrollTop: 600 }, [1, 2, 3])).toBe(false)
})

// The place was set two frames after the rows came, and the growth of the rows
// was followed one frame late: a long chat showed its middle before its end.
it.each([
  { left: 'its end', saved: { scrollTop: 0, atBottom: true }, place: [750, 9500], pinned: true },
  { left: 'the place of its reader', saved: { scrollTop: 600 }, place: [600, 600], pinned: false },
])('a chat opens at $left before any frame is drawn, and stays there as its rows grow', ({ saved, place, pinned }) => {
  const { host, render, laidOut } = openChat(saved, 500)
  render([])
  vi.stubGlobal('requestAnimationFrame', () => 1) // no frame comes
  host.scrollHeight = 1250
  render([1, 2, 3])
  expect(host.scrollTop).toBe(place[0])
  host.scrollHeight = 10_000
  host.scrollTop = 700
  laidOut()
  expect(host.scrollTop).toBe(place[1])
  expect(chatAtBottom.value).toBe(pinned)
})

// Live 1.0.167 (W21): the chat document is new after every chat switch, so it
// mounts before the chat's rows replay. Restoring at mount met an empty chat,
// landed "at the bottom" and pinned there; the rows then pulled the reader to
// the end instead of the place they left.
it('a fresh document restores the reading place once the chat rows arrive', () => {
  const { host, render } = openChat({ scrollTop: 900 }, 500)
  render([])
  host.scrollHeight = 2000
  render([1, 2, 3])
  expect(host.scrollTop).toBe(900)
  expect(chatAtBottom.value).toBe(false)
})

// The rows of an opened chat stand at guessed heights until they are laid out.
// A list that shrinks for a frame moves the view up; nothing followed it then,
// so it was taken for the reader: the chat stayed in the middle of its last answer.
it('a chat opened at its end stays there while its rows take their real heights', () => {
  const { host, on, render } = openChat({ scrollTop: 0, atBottom: true }, 500)
  const frames: Array<() => void> = []
  render([])
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => frames.push(callback))
  host.scrollHeight = 1250
  render([1, 2, 3])
  while (host.scrollTop !== 750) frames.shift()!()
  // The list is 1060 px for a moment, then 1630.
  host.scrollHeight = 1060
  host.scrollTop = host.scrollTop
  host.scrollHeight = 1630
  on.scroll!()
  expect(chatAtBottom.value).toBe(true)
  for (let n = 0; n < 9 && frames.length; n++) frames.shift()!()
  expect(host.scrollTop).toBe(1130)
})

// On a busy computer the frames of an opening are further apart than the pause
// after which a new line is eased: a row that took its height counted as one.
it('an opening lasts until the rows keep their heights, and ends when the reader scrolls', () => {
  const { host, on, render, laidOut } = openChat({ scrollTop: 0, atBottom: true }, 500)
  let now = 1000
  vi.stubGlobal('performance', { now: () => now })
  const frames: Array<(at: number) => void> = []
  render([])
  vi.stubGlobal('requestAnimationFrame', (callback: (at: number) => void) => frames.push(callback))
  const frame = (grow: number) => {
    now += 700
    for (const callback of frames.splice(0)) callback(now)
    host.scrollHeight += grow
    if (grow) laidOut()
    return host.scrollHeight - host.clientHeight - host.scrollTop
  }
  host.scrollHeight = 1250
  render([1, 2, 3])
  expect([frame(60), frame(0), frame(60), frame(0), frame(60)]).toEqual([0, 0, 0, 0, 0])
  on.wheel!({ deltaY: -300 })
  host.scrollTop -= 300
  on.scroll!()
  expect(harness.memory.get('tab'), 'his place is kept from the first scroll').toMatchObject({ atBottom: false, scrollTop: host.scrollTop })
  expect(frame(60)).toBe(360)
  expect(chatAtBottom.value).toBe(false)
})

// The rows at the end are not drawn yet when a click takes the reader there.
// With them the list gets shorter, and the view moves up right after the wheel
// that had scrolled up: the page stayed on the empty place above the new rows.
it('a click that goes to the end is not undone by the wheel before it', () => {
  const { host, on, render, scrolled } = openChat({ scrollTop: 900 }, 26_000)
  render([1, 2, 3])
  on.wheel!({ deltaY: -900 })
  scrolled(0)
  window.__scrollChatToBottom!()
  expect(host.scrollTop).toBe(25_500)
  host.scrollHeight = 25_600
  scrolled(host.scrollTop)
  expect(chatAtBottom.value).toBe(true)
  expect(host.scrollTop).toBe(25_100)
})

// Live 1.1.0 and before: the browser keeps the reader's row in place when an
// older page arrives, so scrollTop grows by the page. Close to the end that
// counted as the reader's return to it, and the first wheel step was undone.
it('an older page that arrives close to the end does not take the reader back to it', () => {
  const { host, on, render, scrolled } = openChat({ scrollTop: 109 }, 609)
  render([1, 2, 3])
  on.wheel!({ deltaY: -150 })
  scrolled(75)
  expect(chatAtBottom.value).toBe(false)
  host.scrollHeight += 319
  scrolled(75 + 319)
  expect(chatAtBottom.value).toBe(false)
  expect(host.scrollTop).toBe(394)
  // The reader's own way back into the band still counts.
  scrolled(410)
  expect(chatAtBottom.value).toBe(true)
  expect(host.scrollTop).toBe(428)
})
