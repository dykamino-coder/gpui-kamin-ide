import { describe, expect, it } from 'vitest'
import { selectDrawableWindow, selectReadingWindow } from './render-window'

const render = (row: string) => row.startsWith('hidden') ? null : row
const key = (row: string) => row
const values = (win: ReturnType<typeof selectDrawableWindow<string, string>>) => win.drawn.map(r => r.value)
const initial = Array.from({ length: 30 }, (_, i) => `row-${i}`)

describe('the mounted window while reading a live turn', () => {
  it('keeps already shown rows while new prose arrives, with the same DOM bound', () => {
    const before = selectDrawableWindow(initial, 12, render)
    const after = selectDrawableWindow([...initial, ...Array.from({ length: 1000 }, (_, i) => `new-${i}`)], 12, render,
      { start: initial[before.start]!, cap: 12, key })
    expect(values(after)).toEqual(values(before))
    expect(after.drawn).toHaveLength(12)
  })

  it('includes newly requested older history without dropping the reading window', () => {
    const after = selectDrawableWindow(['older-2', 'hidden-old', 'older-1', ...initial, 'new'], 14, render,
      { start: 'row-18', cap: 12, key })
    expect(values(after)).toEqual(initial.slice(16))
  })

  it('follows the tail again when the reader returns to latest', () => {
    const rows = [...initial, 'new']
    expect(values(selectDrawableWindow(rows, 12, render))).toEqual(rows.slice(-12))
  })

  it('counts drawable history rather than hidden housekeeping when growing upward', () => {
    const after = selectDrawableWindow(['older-2', 'hidden-old', 'older-1', ...initial.slice(18), 'new'], 14, render,
      { start: 'row-18', cap: 12, key })
    expect(values(after)).toEqual(['older-2', 'older-1', ...initial.slice(18)])
    expect(after.start).toBe(0)
  })

  it('falls back to the current tail after a replacement removes the retained row', () => {
    expect(values(selectDrawableWindow(['replacement'], 12, render,
      { start: 'row-18', cap: 12, key }))).toEqual(['replacement'])
  })

  it('discards a retained key shared with a different conversation or segment', () => {
    const win = selectReadingWindow(initial, 12, render, key, 'other-segment', true,
      { scope: 'old-segment', start: 'row-3', cap: 12 })
    expect(values(win)).toEqual(initial.slice(-12))
    expect(win.retained).toEqual({ scope: 'other-segment', start: 'row-18', cap: 12 })
  })

  it('remembers the first drawable key rather than a skipped housekeeping row', () => {
    const win = selectReadingWindow(['hidden-first', 'visible'], 12, render, key, 'chat', false)
    expect(win.retained?.start).toBe('visible')
    expect(selectReadingWindow(['hidden-only'], 12, render, key, 'chat', true, win.retained).retained).toBeUndefined()
  })
})
