import { describe, expect, it } from 'vitest'
import { switchTurnSnapshot } from './switch-turn-snapshot'
import type { JsonlEntryData } from '../types/jsonl'

describe('the switch cut uses the rendered feed', () => {
  it('keeps all current-turn text across tool results and clones mutable streaming blocks', () => {
    const entries: JsonlEntryData[] = [
      { type: 'assistant', message: { id: 'old', role: 'assistant', content: 'older answer' } },
      { type: 'user', uuid: 'turn', message: { role: 'user', content: 'question' } },
      { type: 'assistant', uuid: 'a', message: { id: 'one', role: 'assistant', content: [{ type: 'text', text: 'shown' }, { type: 'tool_use', id: 'read' }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'read', content: 'file' }] } },
      { type: 'assistant', uuid: 'b', message: { id: 'two', role: 'assistant', content: 'after tool' } },
      { type: 'assistant', isSidechain: true, message: { role: 'assistant', content: 'other agent' } },
    ]
    const cut = switchTurnSnapshot(entries)
    expect(cut.turnId).toBe('turn')
    expect(cut.entries.map(e => e.message?.id)).toEqual(['one', 'two'])
    const blocks = entries[2]!.message!.content as { text?: string }[]
    blocks[0]!.text += ' later delta'
    expect(cut.entries[0]!.message!.content).toBe('shown')
  })

  it('cuts off the preceding engine and sends only visible text from the new one', () => {
    const cut = switchTurnSnapshot([
      { type: 'assistant', message: { role: 'assistant', id: 'old', content: 'previous' } },
      { type: 'system', subtype: 'engine_switch', uuid: 'switch' },
      { type: 'assistant', message: { role: 'assistant', id: 'new', content: [
        { type: 'text', text: 'a' }, { type: 'tool_use', id: 'tool', input: { data: 'x'.repeat(100000) } },
        { type: 'text', text: 'b' },
      ] } },
    ])
    expect(cut.turnId).toBe('switch')
    expect(cut.entries.map(row => row.message?.content)).toEqual(['ab'])
    expect(JSON.stringify(cut).length).toBeLessThan(256)
  })

  it('does not borrow the preceding answer before the first fragment', () => {
    expect(switchTurnSnapshot([
      { type: 'assistant', message: { role: 'assistant', content: 'previous answer' } },
      { type: 'user', uuid: 'new', message: { role: 'user', content: 'new question' } },
    ])).toEqual({ turnId: 'new', entries: [] })
  })
})
