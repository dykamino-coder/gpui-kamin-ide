import { describe, expect, it } from 'vitest'
import { LineIndex, lastRow, nonemptyLine } from './line-index'
import { ViewportRows } from './viewport-rows'

describe('incremental screen index', () => {
  it('matches ordinary scans across scroll, edits and resize', () => {
    const ring = new ViewportRows<string>()
    ring.values.length = 80
    ring.values.fill('')
    const index = new LineIndex(ring.values)
    index.resize()
    const predicates = [nonemptyLine, (line: string) => line.includes('7')]
    for (let step = 0; step < 250; step++) {
      ring.scroll()
      index.scroll()
      ring.values[79] = step % 4 ? `row ${step}` : ''
      index.update(79)
      if (step % 7 === 0) {
        ring.values[10] = '7'
        index.update(10)
      }
      for (const predicate of predicates)
        for (const before of [0, 1, 10, 49, 80]) {
          expect(lastRow(ring.values, predicate, before)).toBe(lastRow(Array.from(ring.values), predicate, before))
        }
    }
    ring.values.length = 30
    index.resize()
    expect(lastRow(ring.values, nonemptyLine)).toBe(lastRow(Array.from(ring.values), nonemptyLine))
  })

  it('tests only damaged rows after initial subscription, irrespective of viewport height', () => {
    for (const height of [80, 1000]) {
      const ring = new ViewportRows<string>()
      ring.values.length = height
      ring.values.fill('history')
      const index = new LineIndex(ring.values)
      index.resize()
      let reads = 0
      const predicate = (line: string) => {
        reads++
        return line.startsWith('next')
      }
      lastRow(ring.values, predicate)
      reads = 0
      for (let chunk = 0; chunk < 200; chunk++) {
        ring.scroll()
        index.scroll()
        ring.values[height - 1] = `next ${chunk}`
        index.update(height - 1)
        expect(lastRow(ring.values, predicate)).toBe(height - 1)
      }
      expect(reads).toBe(400)
    }
  })
})
