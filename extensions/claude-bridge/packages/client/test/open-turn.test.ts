import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OpenTurn } from '../host/open-turn.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

const activity = (sessionId: string, isWorking: boolean, hibernation?: string) => ({
  type: 'session:activity', sessionId, isWorking, ...(hibernation ? { hibernation } : {}),
})
function working() {
  const turn = new OpenTurn()
  turn.receive({ type: 'session:created', sessionId: 'a' })
  turn.receive(activity('a', true))
  return turn
}

it('a turn is open until its own session ends it', () => {
  const turn = working()
  expect(turn.open).toBe(true)
  turn.dropped()
  turn.receive({ type: 'session:created', sessionId: 'a' })
  expect(turn.open).toBe(true)
  turn.receive(activity('a', false))
  expect(turn.open).toBe(false)
})

it('a session that answers for a moment does not finish the turn it did not run', () => {
  const turn = working()
  for (const next of ['b', 'c']) {
    turn.dropped()
    vi.advanceTimersByTime(60_000)
    turn.receive({ type: 'session:created', sessionId: next })
    // A starting CLI is busy, then idle.
    turn.receive(activity(next, true))
    turn.receive(activity(next, false))
    vi.advanceTimersByTime(4_000)
  }
  turn.dropped()
  vi.advanceTimersByTime(60_000)
  expect(turn.open).toBe(true)
})

it('a new session that lasts lets the cut turn go', () => {
  const turn = working()
  turn.dropped()
  turn.receive({ type: 'session:created', sessionId: 'b' })
  turn.receive(activity('b', false))
  vi.advanceTimersByTime(10_000)
  expect(turn.open).toBe(false)
  turn.dropped()
  expect(turn.open).toBe(false)
})

it('a session the server replaced or put to sleep itself leaves no cut turn', () => {
  const replaced = working()
  replaced.receive({ type: 'session:restarted', sessionId: 'b' })
  replaced.receive(activity('b', false))
  expect(replaced.open).toBe(false)
  const asleep = working()
  asleep.receive(activity('b', false, 'asleep'))
  expect(asleep.open).toBe(false)
})
