import { describe, expect, it } from 'vitest'
import type { ContentBlock, JsonlEntryData } from '../../types/jsonl'
import { groupChatSegment } from './prepare-jsonl-entries'

const text = (uuid: string, id: string, value: string): JsonlEntryData => ({
  type: 'assistant', uuid, message: { id, role: 'assistant', content: [{ type: 'text', text: value }] },
})
const tool = (uuid: string, id: string): JsonlEntryData => ({
  type: 'assistant', uuid, message: { id, role: 'assistant', content: [{ type: 'tool_use', id: uuid, name: 'Read', input: {} }] },
})

describe('committed assistant render copies', () => {
  it.each(['claude', 'codex', 'antigravity'])('%s keeps settled prose mounted when an unrelated event arrives', engine => {
    const entries = [text('prose', 'shared', 'Progress before calling tools'), tool('call', 'shared')]
      .map(e => ({ ...e, engine }))
    const first = groupChatSegment(entries)
    const next = groupChatSegment([...entries, { type: 'system', subtype: 'api_request', uuid: 'telemetry' }])
    expect(next[0]).toBe(first[0])
    expect(next[0]!.message!.content).toEqual([{ type: 'text', text: 'Progress before calling tools' }])
  })

  it('reuses narration copies but invalidates a replaced canonical record', () => {
    const entry: JsonlEntryData = { ...tool('narration', 'narration'), thinkingDisplay: 'updates' }
    entry.message!.content = [{ type: 'thinking', thinking: 'Working on the next part' }, ...(entry.message!.content as ContentBlock[])]
    const first = groupChatSegment([entry])[0]
    expect(groupChatSegment([entry])[0]).toBe(first)
    const replaced = { ...entry, message: { ...entry.message, content: [{ type: 'text', text: 'Corrected progress' },
      { type: 'tool_use', id: 'next', name: 'Read', input: {} }] } } as JsonlEntryData
    const next = groupChatSegment([replaced])[0]
    expect(next).not.toBe(first)
    expect(next!.message!.content).toEqual([{ type: 'text', text: 'Corrected progress' }])
  })

  it('does not memoize mutable streaming records', () => {
    const entry = { ...text('stream', 'live', 'first'), __streaming: true }
    expect(groupChatSegment([entry])[0]).toBe(entry)
    entry.message!.content = [{ type: 'text', text: 'second' }]
    expect(groupChatSegment([entry])[0]!.message!.content).toEqual([{ type: 'text', text: 'second' }])
  })
})
