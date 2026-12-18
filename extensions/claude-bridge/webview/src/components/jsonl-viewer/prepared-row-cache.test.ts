import { describe, expect, it, vi } from 'vitest'
import type { JsonlEntryData } from '../../types/jsonl'
import type { ToolResultMap } from '../../lib/tool-result-cache'
import { cachedRow } from './prepared-row-cache'

const prose: JsonlEntryData = { type: 'assistant', uuid: 'prose', message: { role: 'assistant', content: 'Already shown' } }
const call: JsonlEntryData = { type: 'assistant', uuid: 'call', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'Read', input: {} }] } }

describe('prepared rows while other tools finish', () => {
  it('does not redraw established prose on each unrelated tool result', () => {
    const results: ToolResultMap = new Map()
    const prepare = vi.fn(() => () => 'prose')
    let row = cachedRow(undefined, prose, results, '0', prepare)
    const draw = row.draw
    for (let i = 1; i <= 60; i++) {
      results.set(String(i), { content: 'done', isError: false })
      row = cachedRow(row, prose, results, String(i), prepare)
      expect(row.draw).toBe(draw)
    }
    expect(prepare).toHaveBeenCalledTimes(1)
  })

  it('redraws a relevant tool completion and corrected error, including inside a fold', () => {
    const results: ToolResultMap = new Map()
    const fold = { type: 'turn_steps', _stepEntries: [call] } as JsonlEntryData
    const prepare = () => ({ failed: results.get('a')?.isError, completed: results.has('a') })
    let row = cachedRow(undefined, fold, results, '0', prepare)
    expect(row.draw.completed).toBe(false)
    results.set('a', { content: 'failed', isError: true })
    row = cachedRow(row, fold, results, '1', prepare)
    expect(row.draw).toEqual({ failed: true, completed: true })
    results.set('a', { content: 'fixed', isError: false })
    row = cachedRow(row, fold, results, '2', prepare)
    expect(row.draw).toEqual({ failed: false, completed: true })
    const same = row
    results.set('other', { content: 'done', isError: false })
    expect(cachedRow(row, fold, results, '3', prepare).draw).toBe(same.draw)
  })

  it('replaces a same-key row when its content or render flags change', () => {
    const row = cachedRow(undefined, prose, undefined, '0', () => 'old')
    expect(cachedRow(row, { ...prose, interruptedByUser: true }, undefined, '0', () => 'new').draw).toBe('new')
  })
})
