// A reload replays only the newest REPLAY_TAIL_MAX cached rows. When those slots
// were counted over every cached row, a transcript ending in a long run of
// bookkeeping rows (cost-state, telemetry) filled the whole tail with rows the
// chat drops, and the reloaded chat came up empty.
import { describe, it, expect } from 'vitest'
import { ChatReplayWindow } from '@kamin/bridge-client/host'
import { isChatStoredEntry } from '@kamin/bridge-client/host'

const row = (type: string, pos: number) => ({ type, _pos: pos })

function replay(cache: readonly { type: string; _pos?: number }[], count: number) {
  const view = new ChatReplayWindow()
  view.append(cache)
  return view.tail(count)
}

describe('chat replay', () => {
  it('counts only rows the chat keeps toward the tail', () => {
    const cache = [row('user', 0), row('assistant', 1),
      ...Array.from({ length: 50 }, (_, i) => row(i % 2 ? 'cost-state' : 'atis-latch', 2 + i))]
    expect(replay(cache, 10).map((e) => e.type)).toEqual(['user', 'assistant'])
  })

  it('takes the newest kept rows by file position when over the limit', () => {
    const cache = [row('user', 30), row('user', 10), row('mode', 20), row('cost-state', 40), row('assistant', 5)]
    expect(replay(cache, 2).map((e) => e._pos)).toEqual([20, 30])
  })

  it('returns no rows for a zero-sized window', () => {
    expect(replay([row('user', 10)], 0)).toEqual([])
  })

  it('orders short snapshots by file position', () => {
    const cache = [row('assistant', 30), row('user', 10), row('cost-state', 0)]
    expect(replay(cache, 10)).toEqual([cache[1], cache[0]])
    expect(replay(cache, 2)).toEqual([cache[1], cache[0]])
  })

  it('takes the newest chat rows across tagged, live and bookkeeping rows without changing the cache', () => {
    const cache = Object.freeze([row('user', 1), row('assistant', 2), row('mode', 3),
      { type: 'cost-state' }, { type: 'assistant' }, { type: 'ai-title' }])
    expect(replay(cache, 3)).toEqual([cache[1], cache[2], cache[4]])
    expect(replay(cache, 1)).toEqual([cache[4]])
  })

  it('keeps the read bookkeeping types and drops the rest', () => {
    for (const type of ['user', 'assistant', 'system', 'attachment', 'mode', 'permission-mode', 'queue-operation']) {
      expect(isChatStoredEntry({ type })).toBe(true)
    }
    for (const type of ['cost-state', 'atis-latch', 'tools-used', 'api-request', 'api-request-route', 'ai-title', 'file-history-snapshot']) {
      expect(isChatStoredEntry({ type })).toBe(false)
    }
    expect(isChatStoredEntry(null)).toBe(false)
  })
})
