// Switching between chats: A→B→A with delayed replies, switching while B is
// still loading, and switching to a tab whose load fails.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({
  layout: [] as Array<() => unknown>,
  passive: [] as Array<() => unknown>,
}))
vi.mock('preact/hooks', () => ({
  useRef: (current: unknown) => ({ current }),
  useLayoutEffect: (effect: () => unknown) => fixture.layout.push(effect),
  useEffect: (effect: () => unknown) => fixture.passive.push(effect),
}))
vi.mock('../../signals/replay-progress', () => ({ setReplayProgress: vi.fn() }))
vi.mock('../../signals/open-timeline', () => ({ markOpen: vi.fn() }))
import { useJsonlReplay } from './useJsonlReplay'
import { activeTabId, applyTabSwitch, switchTabLocal } from '../../signals/tabs'
import { boundTabId } from '../../signals/session-binding'
import { jsonlEntriesByTab } from '../../signals/jsonl'
import { completedReplays, tabLoadFailures, UNKNOWN_TAB_REASON } from '../../signals/tab-load'

type Listener = (tab: string, status: unknown) => void
function harness() {
  let listener: Listener = () => {}
  const requested: string[] = []
  const bridge = {
    onJsonlStatus: (cb: Listener) => {
      listener = cb
      return () => {}
    },
    requestJsonlReplay: vi.fn((tab: string) => {
      requested.push(tab)
    }),
  }
  let replaying: string | null = null
  const setReplaying = (next: any) => {
    replaying = typeof next === 'function' ? next(replaying) : next
  }
  const mount = (tab: string) => {
    fixture.layout.length = fixture.passive.length = 0
    useJsonlReplay(bridge as any, tab, setReplaying)
    fixture.layout.forEach((e) => e())
    fixture.passive.forEach((e) => e())
  }
  return {
    reply: (tab: string, status: unknown) => listener(tab, status),
    mount,
    requested,
    replaying: () => replaying,
  }
}

beforeEach(() => {
  vi.stubGlobal('window', {})
  completedReplays.clear()
  boundTabId.value = null
  jsonlEntriesByTab.value = new Map()
  tabLoadFailures.value = new Map()
})

describe('tab switching', () => {
  it('refreshes a confirmed empty background chat without covering it again', () => {
    const h = harness()
    switchTabLocal('a')
    h.mount('a')
    h.reply('b', { replayComplete: true })
    switchTabLocal('b')
    h.mount('b')
    expect(h.requested).toEqual(['a', 'b'])
    // Asked for, and bound all the same: history-first-frame.test.tsx has what is shown.
    expect(h.replaying()).toBe('b')
    h.reply('b', { replayComplete: true })
    expect(h.replaying()).toBeNull()
  })

  it('shows loading again when a new replay invalidates the empty snapshot', () => {
    const h = harness()
    switchTabLocal('a')
    h.mount('a')
    h.reply('b', { replayComplete: true })
    h.reply('b', { replayComplete: false })
    switchTabLocal('b')
    h.mount('b')
    expect(h.replaying()).toBe('b')
  })

  it('A→B→A with delayed replies: a late B completion neither binds nor clears A', () => {
    const h = harness()
    switchTabLocal('a')
    h.mount('a')
    switchTabLocal('b')
    h.mount('b')
    switchTabLocal('a')
    h.mount('a')
    h.reply('a', { replayComplete: true })
    expect(boundTabId.value).toBe('a')
    h.reply('b', { replayComplete: true }) // B's reply lands after the user came back
    expect(activeTabId.value).toBe('a')
    expect(boundTabId.value).toBe('a')
    expect(h.replaying()).toBeNull()
  })

  it("a stale host switch for B cannot overtake the user's return to A", () => {
    switchTabLocal('a')
    expect(applyTabSwitch('b', 10_001)).toBe(false)
    expect(activeTabId.value).toBe('a')
    expect(applyTabSwitch('a', 10_002)).toBe(true)
    expect(applyTabSwitch('b', 10_001)).toBe(false) // older sequence, dropped
    expect(activeTabId.value).toBe('a')
  })

  it("switching while B's history is still loading keeps B unbound until B completes", () => {
    const h = harness()
    switchTabLocal('a')
    h.mount('a')
    h.reply('a', { replayComplete: true })
    switchTabLocal('b')
    h.mount('b')
    expect(h.replaying()).toBe('b')
    expect(boundTabId.value).toBe('a') // composer stays gated: the view has not converged
    h.reply('a', { replayComplete: true }) // a duplicate A reply must not rebind A
    expect(boundTabId.value).toBe('a')
    h.reply('b', { replayComplete: true })
    expect(boundTabId.value).toBe('b')
  })

  it('switching to a tab the host cannot load shows a failure, not an empty chat', () => {
    const h = harness()
    switchTabLocal('gone')
    h.mount('gone')
    h.reply('gone', { status: 'watching', replayComplete: true, unknownTab: true })
    expect(tabLoadFailures.value.get('gone')).toBe(UNKNOWN_TAB_REASON)
    expect(boundTabId.value).not.toBe('gone')
    // Retry (re-mount or explicit retry) clears the failure and asks again.
    h.mount('gone')
    expect(tabLoadFailures.value.has('gone')).toBe(false)
    expect(h.requested.filter((t) => t === 'gone')).toHaveLength(2)
  })
})
