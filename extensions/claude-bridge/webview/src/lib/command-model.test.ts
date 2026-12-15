import { describe, it, expect } from 'vitest'
import { busyOf, previewEntry, quiescenceKey, waitingCount, type BridgeState } from './command-model'

const base: BridgeState = {
  connectionStatus: 'connected',
  activeTabId: 't1', boundTabId: 't1', mcpLoading: false, promptReady: true,
  working: false, replayPct: null, entryCount: 10, segmentCount: 2,
  activeSegment: 1, archived: false, settling: false, compacting: false, busy: false, queued: 0,
}

describe('previewEntry', () => {
  it('names a tool call instead of previewing it as blank', () => {
    const e = { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: {} }] } }
    expect(previewEntry(e)).toEqual({ type: 'assistant', tool: 'Bash', text: '[tool:Bash]' })
  })

  it('keeps the subtype so bookkeeping rows are recognisable as such', () => {
    expect(previewEntry({ type: 'system', subtype: 'compact_boundary' }).type).toBe('system:compact_boundary')
  })

  it('flattens string and text-block content', () => {
    expect(previewEntry({ type: 'user', message: { content: 'hello' } }).text).toBe('hello')
    expect(previewEntry({ type: 'assistant', message: { content: [{ type: 'text', text: 'a  b' }] } }).text).toBe('a b')
  })

  it('marks tool results', () => {
    const e = { type: 'user', message: { content: [{ type: 'tool_result', content: 'x' }] } }
    expect(previewEntry(e).text).toBe('[tool_result]')
  })
})

describe('quiescenceKey', () => {
  it('changes when the view rebuilds', () => {
    const before = quiescenceKey(base)
    expect(quiescenceKey({ ...base, connectionStatus: 'connecting' })).not.toBe(before)
    expect(quiescenceKey({ ...base, entryCount: 11 })).not.toBe(before)
    expect(quiescenceKey({ ...base, segmentCount: 3 })).not.toBe(before)
    expect(quiescenceKey({ ...base, boundTabId: 't2' })).not.toBe(before)
  })

  it('ignores the replay percent, which ticks by design', () => {
    expect(quiescenceKey({ ...base, replayPct: 42 })).toBe(quiescenceKey(base))
  })

  it('changes when compaction starts or ends', () => {
    expect(quiescenceKey({ ...base, compacting: true })).not.toBe(quiescenceKey(base))
  })
})

describe('busyOf', () => {
  const idle = { settling: false, working: false, compacting: false, promptReady: true }

  it('reports a compacting chat as busy although no turn is running', () => {
    expect(busyOf(idle)).toBe(false)
    expect(busyOf({ ...idle, compacting: true })).toBe(true)
  })
})

describe('waitingCount', () => {
  it('counts a message the page shows as a Queued card', () => {
    expect(waitingCount([], [{ id: 's1', state: 'queued' }, { id: 's2', state: 'native' }])).toBe(2)
  })

  it('counts a message shown in the queue widget and as a card once', () => {
    expect(waitingCount([{ id: 's1' }, { id: 'l2' }], [{ id: 's1', state: 'queued' }])).toBe(2)
  })

  it('ignores messages the engine already has, refused ones and local answers', () => {
    const held = [
      { id: 'a', state: 'read' },
      { id: 'b', state: 'sending' },
      { id: 'committed', state: 'native', committed: true },
      { id: 'c', state: 'queued', rejected: true },
      { id: 'd', state: 'queued', localResponse: { text: 'ok' } },
    ]
    expect(waitingCount([], held)).toBe(0)
  })
})
