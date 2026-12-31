import { describe, expect, it } from 'vitest'
import { replayJsonlToRenderer } from '../host/chat-history-replay.js'
import type { ChatHistoryStore } from '../host/chat-history-store.js'
import { heldPage, openingHistory } from '../host/opening-history.js'
import type { SentRecord } from '../session/sent-record.js'

function history(count = 4500): SentRecord[] {
  return Array.from({ length: count }, (_, i) => {
    const role = i % 2 === 0 ? 'user' : 'assistant'
    return {
      type: role, uuid: String(i), parentUuid: i ? String(i - 1) : null,
      _pos: i * 100, _posEnd: (i + 1) * 100, _ord: i,
      message: { role, content: 'Message ' + i, ...(i % 2 ? { id: 'answer-' + i } : {}) },
    }
  })
}

describe('the last screen of an open conversation', () => {
  it('keeps the whole source and can walk back to the first byte without a mirror', () => {
    const source = history()
    const end = openingHistory(source)
    expect(end).toEqual(source.slice(-200))
    const read = [...end]
    while (read[0]!._pos) {
      const page = heldPage(source, read[0]!._pos!, 400)!
      expect(page.length).toBeGreaterThan(0)
      read.unshift(...page)
    }
    expect(read).toEqual(source)
    expect(source).toHaveLength(4500)
  })

  it('limits only a fresh chat and brackets all frames before handing over live data', () => {
    const rows = history()
    const state = {
      tabId: 'tab', host: { replayHandoff() {} }, batcher: { flushMain() {}, flushSubagent() {} },
      streams: { snapshot: () => [{ uuid: 'live' }] }, cachedSubagentEntries: new Map(),
      cachedJsonlStatus: { status: 'watching', replayComplete: true }, getChatEntries: () => rows,
    } as unknown as ChatHistoryStore
    const capture = (opening: boolean) => {
      const events: unknown[] = []
      replayJsonlToRenderer.call(state, {
        opening, to: (name, _tab, payload) => {
          if (Array.isArray(payload)) events.push([payload[0].uuid, payload.length])
          else events.push([name, payload])
        },
      })
      return events
    }
    expect(capture(true)).toEqual([
      ['jsonl-status', { status: 'watching', replayComplete: false, opening: true }],
      ['4300', 150], ['4450', 50],
      ['jsonl-status', { status: 'watching', replayComplete: true, noUsageBefore: 430000 }],
      ['streaming-entry', { uuid: 'live' }],
    ])
    expect(capture(false)[1]).toEqual(['0', 150])
    rows[1]!.message!.usage = { input_tokens: 7, output_tokens: 12 }
    expect(capture(true)[1]).toEqual(['0', 150])
  })

  it.each([
    ['missing parent', { parentUuid: 'missing' }],
    ['same answer split across the cut', { message: { role: 'assistant', id: 'answer-4499', content: 'edited' } }],
    ['unindexed task', { message: { role: 'assistant', content: [{ type: 'tool_use', name: 'TaskCreate' }] } }],
    ['only model label', { message: { role: 'assistant', id: 'a', model: 'first', content: 'old' } }],
    ['old-server accounting', { message: { role: 'assistant', id: 'a', usage: {}, content: 'cost' } }],
    ['compaction', { type: 'system', subtype: 'compact_boundary' }],
    ['receipt', { type: 'queue-operation' }],
    ['unlocated row', { _pos: undefined }],
    ['unknown field', { newMetadata: 1 }],
  ])('retains the full replay for %s', (_, change) => {
    const source = history()
    Object.assign(source[3]!, change)
    expect(openingHistory(source)).toBe(source)
  })

  it('never bridges a hole or an invalid cursor', () => {
    const source = history(50)
    source.splice(15, 1)
    expect(heldPage(source, 3000, 20)).toBeUndefined()
    expect(heldPage(source, 3001, 20)).toBeUndefined()
    expect(heldPage(source, 3000, -1)).toBeUndefined()
  })
})
