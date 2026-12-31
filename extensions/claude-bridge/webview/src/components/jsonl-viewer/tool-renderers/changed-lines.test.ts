import { describe, expect, it } from 'vitest'
import { changedLines } from './changed-lines'

const drawn = (before: string, after: string) =>
  changedLines(before, after).map(line => `${line.kind[0]}${line.number} ${line.text}`)

describe('the lines of an edit', () => {
  it('shows what both texts share once', () => {
    expect(drawn('a\nb\nc', 'a\nx\ny\nc')).toEqual(['k1 a', 'r2 b', 'a2 x', 'a3 y', 'k4 c'])
  })
  it('shows a pure insertion without removed lines', () => {
    expect(drawn('a\na', 'a\na\na')).toEqual(['k1 a', 'k2 a', 'a3 a'])
  })
  it('keeps a shared line between two changes', () => {
    expect(drawn('let a = 1\ncover(a)', 'let a = 2\ncover(a)\nask(a)')).toEqual(['r1 let a = 1', 'a1 let a = 2', 'k2 cover(a)', 'a3 ask(a)'])
  })
  it('shows the middle of a very long edit whole', () => {
    const lines = (mark: string) => Array.from({ length: 600 }, (_, i) => i === 300 ? 'same' : `${mark}${i}`).join('\n')
    const shown = changedLines(lines('a'), lines('b'))
    expect(shown.filter(line => line.kind === 'removed')).toHaveLength(600)
    expect(shown.filter(line => line.kind === 'added')).toHaveLength(600)
  })
  it('handles an edit that only removes or only writes', () => {
    expect(drawn('a', '')).toEqual(['r1 a'])
    expect(drawn('', 'a')).toEqual(['a1 a'])
    expect(drawn('a', 'a')).toEqual(['k1 a'])
  })
})
