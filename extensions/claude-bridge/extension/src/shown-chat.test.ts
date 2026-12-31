import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const kaminide = vi.hoisted(() => ({ sessions: { active: { id: 'A' } as { id: string } | undefined, updateSession: vi.fn(async () => undefined) } }))
vi.mock('kaminide', () => kaminide)
import { clearDisplayedTab, reportDisplayedTab } from '@kamin/bridge-host/displayed-tab'
import { ShownChat } from './shown-chat'

const sessions = new Map([['tab-a', 'A'], ['tab-b', 'B']])

function setup(token = 'token') {
  let last = { tabId: 'tab-a' as string | null, seq: 1, generation: 0 }
  const host = { getTabManager: () => ({ activeSwitch: () => last }), getConfigStore: () => ({ get: () => ({ token }) }) }
  const shown = new ShownChat(host as never, sessions)
  /** The Bridge makes the tab active; the page has not heard of it yet. */
  const choose = (tabId: string) => {
    last = { tabId, seq: last.seq + 1, generation: 0 }
    kaminide.sessions.active = { id: sessions.get(tabId)! }
    shown.activated(kaminide.sessions.active as never)
    return last.seq
  }
  return { shown, choose }
}

beforeEach(() => { vi.useFakeTimers(); clearDisplayedTab(); kaminide.sessions.updateSession.mockClear() })
afterEach(() => { vi.useRealTimers() })

// Live 30.12: A on the screen, B and A pressed while the page was busy. It
// still had B ahead of it, "shows A" was the word from before, and what was
// typed for A went into B.
it('there and back again: only a page past both switches shows the chat', async () => {
  const { shown, choose } = setup()
  reportDisplayedTab('tab-a', 1)
  kaminide.sessions.updateSession.mockClear()
  const there = choose('tab-b')
  const back = choose('tab-a')
  const seen = vi.fn()
  const answer = shown.shows('A').then(seen)
  await vi.advanceTimersByTimeAsync(0)
  expect(seen).not.toHaveBeenCalled()
  expect(kaminide.sessions.updateSession).not.toHaveBeenCalledWith('A', { metadata: { bridgeShowing: true } })
  reportDisplayedTab('tab-b', there)
  await vi.advanceTimersByTimeAsync(0)
  expect(seen).not.toHaveBeenCalled()
  reportDisplayedTab('tab-a', back)
  await answer
  expect(seen).toHaveBeenCalledWith(true)
  expect(kaminide.sessions.updateSession).toHaveBeenLastCalledWith('A', { metadata: { bridgeShowing: true } })
  shown.dispose()
})

it('a page that shows the chat already answers at once, a later question ends the one before', async () => {
  const { shown } = setup()
  reportDisplayedTab('tab-a', 1)
  await expect(shown.shows('A')).resolves.toBe(true)
  const first = shown.shows('B')
  await expect(shown.shows('A')).resolves.toBe(true)
  await expect(first).resolves.toBe(false)
  shown.dispose()
})

it('says no after a while, and when it ends: the program asks again', async () => {
  const { shown } = setup()
  const late = shown.shows('A')
  await vi.advanceTimersByTimeAsync(5000)
  await expect(late).resolves.toBe(false)
  const ended = shown.shows('A')
  shown.dispose()
  await expect(ended).resolves.toBe(false)
})

it('without a token the form for it is what every session shows', async () => {
  const { shown } = setup('')
  await expect(shown.shows('A')).resolves.toBe(true)
  shown.dispose()
})

it('answers both the keyboard and the cover when a replacement page catches up', async () => {
  const { shown, choose } = setup()
  const seq = choose('tab-b')
  const keys = shown.shows('B')
  await vi.advanceTimersByTimeAsync(400)
  const cover = shown.shows('B')
  clearDisplayedTab()
  await vi.advanceTimersByTimeAsync(800)
  reportDisplayedTab('tab-b', seq, 0)
  await expect(Promise.all([keys, cover])).resolves.toEqual([true, true])
  await expect(shown.shows('B')).resolves.toBe(true)
  shown.dispose()
})

it('keeps the switch check when both callers see a legacy tab-only report', async () => {
  const { shown, choose } = setup()
  const seq = choose('tab-b')
  const pending = [shown.shows('B'), shown.shows('B')]
  reportDisplayedTab('tab-b')
  await vi.advanceTimersByTimeAsync(5000)
  await expect(Promise.all(pending)).resolves.toEqual([false, false])
  const retry = shown.shows('B')
  reportDisplayedTab('tab-b', seq, 0)
  await expect(retry).resolves.toBe(true)
  shown.dispose()
})
