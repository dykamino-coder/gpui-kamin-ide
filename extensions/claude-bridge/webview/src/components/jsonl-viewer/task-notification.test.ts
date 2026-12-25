import { describe, expect, it } from 'vitest'
import type { JsonlEntryData } from '../../types/jsonl'
import { groupConsecutiveToolCalls } from './utils'
import { entryIsVisible } from './prepare-jsonl-entries'

const xml = (fields = '', status = 'completed') => `<task-notification><task-id>task-42</task-id><status>${status}</status><summary>Build &amp; test</summary>${fields}</task-notification>`
const entry = (content: string, extra = {}) => ({ type: 'user', uuid: 'notice', message: { role: 'user', content }, ...extra }) as JsonlEntryData
const tool = (name: string) => ({ type: 'assistant', uuid: name, message: { id: `msg-${name}`, content: [{ type: 'tool_use', id: name, name, input: {} }] } }) as JsonlEntryData

describe('tool bursts across CLI service records', () => {
  it('retains service records in order between call groups for the enclosing fold', () => {
    const notice = entry(xml(), { isMeta: true })
    const records = [tool('Read'), { type: 'system', subtype: 'turn_duration', message: { content: 'timing' } }, tool('Bash'), notice, { type: 'user', isMeta: true, message: { content: 'service hint' } }, tool('Edit'), { type: 'system', subtype: 'local_command', content: 'Background task completed' }, tool('TaskOutput') ] as JsonlEntryData[]
    const grouped = groupConsecutiveToolCalls(records)
    expect(grouped.map(e => e.type)).toEqual(['tool_group', 'system', 'tool_group', 'user', 'user', 'tool_group', 'system', 'tool_group'])
    expect(grouped.flatMap(e => e._groupEntries ?? [e])).toEqual(records)
    expect(grouped[3]).toBe(notice)
    expect(entryIsVisible(notice, { toolResults: undefined, isLatestSegment: true, chainUuids: null })).toBe(true)
  })
  it.each([entry('Human prompt'), { type: 'assistant', message: { content: [{ type: 'text', text: 'Explanation' }] } }, { type: 'system', subtype: 'compact_boundary' }])('preserves conversation boundaries', boundary => {
    expect(groupConsecutiveToolCalls([tool('Read'), boundary as JsonlEntryData, tool('Bash')]).filter(e => e.type === 'tool_group')).toHaveLength(2)
  })
  it('does not absorb a live streaming tool into a finalized burst', () => {
    const live = { ...tool('Bash'), __streaming: true }
    expect(groupConsecutiveToolCalls([tool('Read'), live])[1]).toBe(live)
  })
})
