import { expect, it, vi } from 'vitest'
import { handleTabFrame as handleServerMessage } from '@kamin/bridge-client/host/tab-frame-host'
import type { HandlerCtx } from '@kamin/bridge-client/host/server-frame-types'
import { LiveStreamCache } from '@kamin/bridge-client/host'
import { SEND_WINDOW, ViewOutbox } from '@kamin/bridge-host/view-outbox'
import { appendStreamingText, STREAM_STUB_TTL_MS, type StreamingTextDelta } from '@kamin/bridge-client/host'

it('accumulates streaming text and thinking in the host while every renderer is muted', () => {
  const streams = new LiveStreamCache()
  const send = vi.fn()
  const ctx = {
    tabId: 'tab', window: { webContents: { send } }, isRendererMuted: () => true,
    streams,
  } as unknown as HandlerCtx
  const message = (data: unknown) => handleServerMessage(data as any, ctx)
  message({ type: 'streaming:entry', entry: { __streaming: true, message: { id: 'turn', content: [{ type: 'text', text: 'before' }, { type: 'thinking', thinking: '' }] } } })
  message({ type: 'streaming:delta', msgId: 'turn', blockIdx: 0, appendText: ' while closed', kind: 'text' })
  message({ type: 'streaming:delta', msgId: 'turn', blockIdx: 1, appendText: 'reason', kind: 'thinking' })
  message({ type: 'streaming:delta', msgId: 'old', blockIdx: 0, appendText: 'wrong', kind: 'text' })
  expect(streams.snapshot()[0]?.message?.content).toEqual([{ type: 'text', text: 'before while closed' }, { type: 'thinking', thinking: 'reason' }])
  expect(send).not.toHaveBeenCalled()
  message({ type: 'streaming:entry', entry: { __streaming: false, message: { id: 'turn' } } })
  expect(streams.snapshot()).toEqual([])
})

it('drops disconnected compaction markers without dropping a withheld answer', () => {
  const streams = new LiveStreamCache()
  const answer = { __streaming: true, message: { id: 'text', content: 'partial' } }
  streams.set(answer, true)
  streams.set({ __streaming: true, __compaction: true, message: { id: 'compact' } }, true)
  streams.clearCompaction()
  expect(streams.snapshot()).toEqual([answer])
  expect(streams.takeWithheld()).toEqual([answer])
  streams.clearText()
})

it('drops a cached compaction marker once the compaction result arrives', () => {
  const streams = new LiveStreamCache()
  const cache: any[] = []
  const ctx = {
    tabId: 'tab', window: { webContents: { send: vi.fn() } }, isRendererMuted: () => false,
    streams,
    pushJsonlCache: (entries: any[]) => cache.push(...entries),
    batcher: { queueMain: vi.fn() },
  } as unknown as HandlerCtx
  const message = (data: unknown) => handleServerMessage(data as any, ctx)
  // The final snapshot was lost (reconnect mid-compaction).
  message({ type: 'streaming:entry', entry: { __streaming: true, __compaction: true, message: { id: 'compact', content: [] } } })
  message({ type: 'jsonl:entries', entries: [{ type: 'user', uuid: 'u', message: { role: 'user', content: 'unrelated' } }] })
  expect(streams.snapshot()[0]?.__compaction).toBe(true)
  message({ type: 'jsonl:entries', entries: [{ type: 'system', subtype: 'compact_boundary', uuid: 'b' }] })
  expect(streams.snapshot()).toEqual([])
})

const stub = (id: string) => ({ __streaming: true, message: { id, content: [{ type: 'text', text: '' }] } })

it('delivers each delta once when history blocks serialization of the initial frame', async () => {
  const streams = new LiveStreamCache()
  const pending: Promise<boolean>[] = []
  let rendered: unknown
  const outbox = new ViewOutbox(async ({ channel, payload }) => {
    if (channel === 'streaming-entry') rendered = structuredClone(payload)
    if (channel === 'streaming-delta') appendStreamingText(rendered, payload as StreamingTextDelta)
    return true
  })
  // Fill the window until the first transport promises settle at the next microtask.
  outbox.stream(Array.from({ length: SEND_WINDOW + 1 }, () => ({ channel: 'history' })))
  const send = (channel: string, _tab: string, payload: unknown) => pending.push(outbox.post({ channel, payload }))
  const ctx = { tabId: 'tab', window: { webContents: { send } }, streams } as unknown as HandlerCtx
  const message = (data: unknown) => handleServerMessage(data as any, ctx)
  message({ type: 'streaming:entry', entry: { __streaming: true, message: { id: 'a', content: [
    { type: 'text', text: 'hello' }, { type: 'thinking', thinking: '' },
  ] } } })
  message({ type: 'streaming:delta', msgId: 'a', blockIdx: 0, appendText: ' world', kind: 'text' })
  message({ type: 'streaming:delta', msgId: 'a', blockIdx: 1, appendText: 'reason', kind: 'thinking' })
  expect(rendered).toBeUndefined()
  await Promise.all(pending)
  expect(rendered).toEqual(streams.snapshot()[0])
})

it('keeps overlapping answers separate, including late deltas and final frames', () => {
  const streams = new LiveStreamCache()
  const a = stub('a'), b = stub('b')
  streams.set(a, false)
  streams.set(b, false)
  streams.append({ msgId: 'a', blockIdx: 0, appendText: 'tail', kind: 'text' }, true)
  const snapshot = streams.snapshot()
  expect(snapshot.map(e => e.message?.id)).toEqual(['a', 'b'])
  streams.append({ msgId: 'a', blockIdx: 0, appendText: '2', kind: 'text' }, true)
  const resumed = streams.takeWithheld()
  expect(resumed).toHaveLength(1)
  expect(streams.takeWithheld()).toEqual([])
  streams.append({ msgId: 'a', blockIdx: 0, appendText: '3', kind: 'text' }, false)
  expect(a.message.content[0]?.text).toBe('')
  expect(snapshot[0]?.message?.content).toEqual([{ type: 'text', text: 'tail' }])
  expect(resumed[0]?.message?.content).toEqual([{ type: 'text', text: 'tail2' }])
  expect(streams.snapshot()[0]?.message?.content).toEqual([{ type: 'text', text: 'tail23' }])
  streams.set({ ...a, __streaming: false }, false)
  expect(streams.snapshot()).toEqual([b])
})

it('retains the first growing answer while another 32 are active in a muted tab', () => {
  const streams = new LiveStreamCache()
  try {
    for (let i = 0; i < 33; i++) streams.set(stub(String(i)), true)
    streams.append({ msgId: '0', blockIdx: 0, appendText: 'first', offset: 0, kind: 'text' }, true)
    expect(streams.takeWithheld().find(row => row.message?.id === '0')?.message?.content)
      .toEqual([{ type: 'text', text: 'first' }])
  } finally { streams.clearText() }
})

it('bounds undated compaction markers without evicting a live answer', () => {
  const streams = new LiveStreamCache()
  try {
    streams.set(stub('answer'), true)
    for (let i = 0; i < 50; i++) streams.set({ ...stub(String(i)), __compaction: true }, true)
    expect(streams.snapshot().filter(row => row.__compaction)).toHaveLength(16)
    expect(streams.snapshot()[0]?.message?.id).toBe('answer')
  } finally { streams.clearText() }
})

it('bounds lost snapshots and retires idle text without dropping a growing answer', () => {
  const streams = new LiveStreamCache()
  vi.useFakeTimers()
  try {
    for (let i = 0; i < 50; i++) streams.set(stub(String(i)), true)
    expect(streams.snapshot()).toHaveLength(50)
    vi.advanceTimersByTime(STREAM_STUB_TTL_MS - 1)
    streams.append({ msgId: '34', blockIdx: 0, appendText: 'alive', kind: 'text' }, true)
    streams.set(stub('next'), true)
    vi.advanceTimersByTime(2)
    expect(streams.takeWithheld().map(e => e.message?.id)).toEqual(['34', 'next'])
    vi.advanceTimersByTime(STREAM_STUB_TTL_MS + 1)
    // A late delta cannot revive a stub even if nobody read the cache while idle.
    streams.append({ msgId: '34', blockIdx: 0, appendText: 'late', kind: 'text' }, true)
    expect(streams.snapshot()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})

it('delivers the continuation of a string snapshot when the tab is shown without changing queued frames', () => {
  const cache = new LiveStreamCache()
  const start = { __streaming: true, message: { id: 'reply', content: 'before' } }
  const delta = { kind: 'text' as const, msgId: 'reply', blockIdx: 0, appendText: ' after' }
  cache.set(start, false)
  try {
    cache.append({ ...delta, blockIdx: 1 }, true)
    cache.append({ ...delta, kind: 'thinking' }, true)
    expect(cache.takeWithheld()).toEqual([])
    cache.append(delta, true)
    const [first] = cache.takeWithheld()
    expect(first?.message?.content).toBe('before after')
    expect(start.message.content).toBe('before')
    cache.append(delta, true)
    expect(cache.takeWithheld()[0]?.message?.content).toBe('before after after')
    expect(first?.message?.content).toBe('before after')
    expect(cache.takeWithheld()).toEqual([])
  } finally {
    cache.clearText()
  }
})
