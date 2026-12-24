import { afterEach, beforeEach, expect, it } from 'vitest'
import { getRenderModel } from '../components/jsonl-viewer/derived-cache'
import type { JsonlEntryData } from '../types/jsonl'
import { activeSegmentIdx, compactSegments, setActiveSegment } from './compact-segments'
import { appendJsonlEntries, clearJsonlEntries, getJsonlEntries, getJsonlStructureVersion, prependJsonlEntries } from './jsonl'
import { activeTabId } from './tabs'

const tab = 'compact-history'
const prompt = (pos: number): JsonlEntryData => ({
  type: 'user', _pos: pos, uuid: 'user-' + pos, message: { role: 'user', content: 'prompt ' + pos },
})
const boundary = (pos: number): JsonlEntryData => ({
  type: 'system', subtype: 'compact_boundary', _pos: pos, uuid: 'boundary-' + pos,
  timestamp: new Date(2026, 0, 1, 0, pos).toISOString(),
})
const tool = (pos: number): JsonlEntryData => ({
  type: 'assistant', _pos: pos, message: { role: 'assistant', id: 'm' + pos,
    content: [{ type: 'tool_use', name: 'Read', id: 't' + pos, input: {} }] },
})
const visible = () => getRenderModel(tab, getJsonlEntries(tab), compactSegments.value,
  activeSegmentIdx.value, getJsonlStructureVersion(tab)).visibleMerged

beforeEach(() => { activeTabId.value = tab })
afterEach(() => {
  setActiveSegment(-1)
  clearJsonlEntries(tab)
  activeTabId.value = null
})

it('keeps UUID-less tools in their own segment through five compactions and reverse paging', () => {
  const pages = Array.from({ length: 5 }, (_, i) => {
    const pos = 10 * (i + 1)
    return [boundary(pos), prompt(pos + 1), tool(pos + 2), tool(pos + 3)]
  })
  appendJsonlEntries(tab, pages[4]!)
  for (const page of pages.slice(0, 4).reverse()) prependJsonlEntries(tab, page)
  prependJsonlEntries(tab, [prompt(1)])
  expect(compactSegments.value).toHaveLength(6)
  for (let i = 1; i <= 5; i++) {
    setActiveSegment(i)
    const entries = visible()
    expect(entries.map(e => e.type)).toEqual(['system', 'user', 'tool_group'])
    expect(entries[2]?._groupEntries?.map(e => e._pos)).toEqual([10 * i + 2, 10 * i + 3])
    expect(entries[1]?.uuid).toBe('user-' + (10 * i + 1))
  }
})

it('never folds a subagent tool into the main conversation', () => {
  appendJsonlEntries(tab, [prompt(1), boundary(2), { ...tool(3), isSidechain: true, uuid: 'sub' },
    { ...tool(4), uuid: 'main' }])
  expect(visible().at(-1)?._groupEntries?.map(e => e.uuid)).toEqual(['main'])
})

it('recounts an archived segment when a late block finishes a previously empty answer', () => {
  const part = (pos: number, text: string): JsonlEntryData => ({
    type: 'assistant', _pos: pos, uuid: 'p' + pos,
    message: { role: 'assistant', id: 'split', content: [{ type: 'text', text }] },
  })
  appendJsonlEntries(tab, [prompt(1), part(2, ''), boundary(4), prompt(5)])
  expect(compactSegments.value[0]?.visibleCount).toBe(1)
  appendJsonlEntries(tab, [part(3, 'arrived later')])
  appendJsonlEntries(tab, [boundary(6)])
  expect(compactSegments.value[0]?.visibleCount).toBe(2)
  setActiveSegment(0)
  expect(visible().map(e => e.type)).toEqual(['user', 'assistant'])
})

it('keeps the selected history stable across live compactions and excludes service rows from the message count', () => {
  appendJsonlEntries(tab, [prompt(1),
    { type: 'system', subtype: 'engine_switch', _pos: 2, uuid: 'switch' },
    { type: 'system', subtype: 'away_summary', _pos: 3, uuid: 'empty', content: ' ' }])
  expect(compactSegments.value).toHaveLength(0)
  for (let i = 1; i <= 5; i++) {
    appendJsonlEntries(tab, [boundary(i * 10), prompt(i * 10 + 1)])
    expect(compactSegments.value).toHaveLength(i + 1)
    if (i === 1) setActiveSegment(0)
    expect(activeSegmentIdx.value).toBe(0)
    expect(compactSegments.value[0]?.visibleCount).toBe(1)
    expect(visible().map(e => e.uuid)).toEqual(['user-1', 'switch'])
  }
  setActiveSegment(-1)
  expect(visible().map(e => e.uuid)).toEqual(['boundary-50', 'user-51'])
})

for (const engine of ['claude', 'codex', 'antigravity']) {
  it(`${engine}: a prompt, sixty calls and a text answer are two conversation messages`, () => {
    appendJsonlEntries(tab, [prompt(1), ...Array.from({ length: 60 }, (_, i) => tool(i + 2)),
      { type: 'user', _pos: 63, message: { role: 'user', content:
        'MCP task 12345678-1234-1234-1234-123456789abc (user-tools/PowerShell) completed.' } },
      { type: 'assistant', _pos: 64, message: { role: 'assistant', id: 'answer',
        content: [{ type: 'text', text: 'Answer' }] } }, boundary(65)])
    expect(compactSegments.value[0]?.visibleCount).toBe(2)
  })
}
