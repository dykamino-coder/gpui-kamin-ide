import { describe, expect, it } from 'vitest'
import { RunKeys } from './run-keys'

describe('RunKeys', () => {
  it('keeps the key while the window slides over one run', () => {
    const keys = new RunKeys()
    const first = keys.next()(['c', 'd', 'e'])
    expect(keys.next()(['a', 'b', 'c', 'd'])).toBe(first)
    expect(keys.next()(['y', 'z', 'a'])).toBe(first)
  })

  it('gives a run that shares no row with the last render its own key', () => {
    const keys = new RunKeys()
    const first = keys.next()(['a', 'b'])
    expect(keys.next()(['c', 'd'])).not.toBe(first)
  })

  it('never gives one key to two runs when a run is split', () => {
    const keys = new RunKeys()
    keys.next()(['b', 'c'])
    const whole = keys.next()(['a', 'b', 'c'])
    const run = keys.next()
    const parts = [run(['a']), run(['b', 'c'])]
    expect(parts[0]).toBe(whole)
    expect(new Set(parts).size).toBe(2)
  })
})
