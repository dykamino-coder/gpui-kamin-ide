import { describe, expect, it } from 'vitest'
import type { JsonlEntryData } from '../../types/jsonl'
import { parseTaskNotification, taskNotificationText } from './task-notification'
import { groupConsecutiveToolCalls } from './utils'
import { entryIsVisible } from './prepare-jsonl-entries'

const xml = (fields = '', status = 'completed') => `<task-notification><task-id>task-42</task-id><status>${status}</status><summary>Build &amp; test</summary>${fields}</task-notification>`
const entry = (content: string, extra = {}) => ({ type: 'user', uuid: 'notice', message: { role: 'user', content }, ...extra }) as JsonlEntryData
const tool = (name: string) => ({ type: 'assistant', uuid: name, message: { id: `msg-${name}`, content: [{ type: 'tool_use', id: name, name, input: {} }] } }) as JsonlEntryData

describe('task notification payload', () => {
  it.each(['completed', 'failed', 'running'])('parses %s without a result', status => {
    expect(parseTaskNotification(xml('', status))).toEqual({ summary: 'Build & test', status, taskId: 'task-42', result: undefined, fields: [] })
  })
  it('renders a cancelled runtime envelope structured, with its tool (owner report, 1.0.182)', () => {
    const text = '<task-notification><task-id>9c1d</task-id><status>cancelled</status><summary>MCP task 9c1d (user-tools/PowerShell) cancelled.</summary><result>Task cancelled: Task was cancelled by the server</result></task-notification>'
    expect(parseTaskNotification(text)).toEqual({ summary: 'MCP task 9c1d (user-tools/PowerShell) cancelled.', status: 'cancelled', tool: 'PowerShell', taskId: '9c1d', result: 'Task cancelled: Task was cancelled by the server', fields: [] })
  })
  it('carries an unknown status as written instead of falling back to raw XML', () => {
    expect(parseTaskNotification(xml('', 'paused'))?.status).toBe('paused')
    expect(parseTaskNotification('MCP task t-1 (user-tools/Bash) expired.')).toMatchObject({ status: 'expired', tool: 'Bash' })
  })
  it('preserves code indentation, literal tags and comparisons in result', () => {
    const code = '\n  if (a < b && b > 0) {\n    return "<div>result</div>"\n  }\n'
    expect(parseTaskNotification(xml(`<result>${code}</result>`))?.result).toBe(code)
  })
  it('decodes entities once, safely, including numeric Unicode', () => {
    expect(parseTaskNotification(xml('<result>&lt;script&gt;&amp;lt; &#x1f600; &#60; &quot; &apos;</result>'))?.result).toBe('<script>&lt; 😀 < " \'')
  })
  it('preserves CDATA and metadata', () => {
    const task = parseTaskNotification(xml('<result><![CDATA[a &lt; b]]></result><output-file>/tmp/out</output-file><tool-use-id>tool-1</tool-use-id><usage><tokens>24</tokens></usage>'))!
    expect(task.result).toBe('a &lt; b')
    expect(task.fields).toEqual([['output-file', '/tmp/out'], ['tool-use-id', 'tool-1'], ['usage', '<tokens>24</tokens>']])
  })
  it.each([xml('<unknown>value</unknown>'), xml('<result>broken'), xml('', ''), xml('', 'Not &lt;b&gt;a word'), xml('<status>failed</status>'), '<other>text</other>'])('falls back for unknown or broken XML', text => {
    expect(parseTaskNotification(text)).toBeNull()
  })
  it('recognizes string and text-block service records, including malformed payloads', () => {
    expect(taskNotificationText(entry(xml()))).toBe(xml())
    expect(taskNotificationText(entry('', { message: { content: [{ type: 'text', text: xml() }] } }))).toBe(xml())
    expect(taskNotificationText(entry('<task-notification>broken'))).not.toBeNull()
    expect(taskNotificationText(entry(xml() + '\nHuman instruction'))).toBeNull()
  })
})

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
