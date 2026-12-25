// The tool-result map holds the full text of every tool result over the whole
// history. On a marathon session (the active tab is never evicted) it grew until
// the shared renderer hit its ~4GB heap ceiling. It is now capped by total text
// size, evicting OLDEST first — the chat only renders the recent tail, so a
// scrolled-off old result being dropped is invisible, while every visible
// (recent) result stays intact.
import { describe, it, expect } from 'vitest'
import { bumpStructureVersion, forgetStructure, getJsonlStructureVersion } from '../signals/jsonl-structure'
import { getToolResults, dropToolResults } from '../signals/render-models'
import type { JsonlEntryData } from '../types/jsonl'

// A user entry carrying one tool_result of `size` chars for `id`.
const result = (id: string, size: number): JsonlEntryData =>
  ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'x'.repeat(size) }] } } as unknown as JsonlEntryData)

const CAP = 24_000_000

describe('tool-result map cap', () => {
  it('drops the oldest result on prepend and does not resurrect it from an earlier duplicate', () => {
    const tab = 'repeated-old-page'
    const sample = (rows: JsonlEntryData[], count: number) => {
      bumpStructureVersion(tab, 0, count)
      return getToolResults(tab, rows, getJsonlStructureVersion(tab))
    }
    try {
      const tail = [result('tail', CAP - 10)]
      const first = sample(tail, 0)
      const rows = [result('dropped', 12), ...tail]
      const second = sample(rows, 1)
      expect(second.totalChars).toBe(CAP - 10)
      expect(second.map?.get('tail')).toBe(first.map?.get('tail'))
      expect(second.map?.has('dropped')).toBe(false)
      const third = sample([result('dropped', 1), ...rows], 1)
      expect(third.map?.has('dropped')).toBe(false)
      expect(third.totalChars).toBe(CAP - 10)
    } finally {
      dropToolResults(tab)
      forgetStructure(tab)
    }
  })

  it('rebuilds when a prepend and a later append both occurred before the next render', () => {
    const tab = 'batched-page'
    const tail = [result('tail', 12)]
    try {
      bumpStructureVersion(tab)
      getToolResults(tab, tail, getJsonlStructureVersion(tab))
      bumpStructureVersion(tab, 0, 1)
      bumpStructureVersion(tab, Infinity)
      const updated = getToolResults(tab, [result('older', 4), ...tail, result('latest', 8)], getJsonlStructureVersion(tab))
      expect([...updated.map!.keys()]).toEqual(['older', 'tail', 'latest'])
      expect(updated.totalChars).toBe(24)
    } finally {
      dropToolResults(tab)
      forgetStructure(tab)
    }
  })

  it('keeps everything while under the cap', () => {
    dropToolResults('t')
    const entries = [result('a', 1000), result('b', 2000)]
    const { map, totalChars } = getToolResults('t', entries, 1)
    expect(map?.size).toBe(2)
    expect(totalChars).toBe(3000)
  })

  it('evicts the OLDEST results once the total text exceeds the cap', () => {
    dropToolResults('t2')
    // Five 6M-char results = 30M > 24M cap. Oldest evicted until under.
    const big = 6_000_000
    const entries = [result('r0', big), result('r1', big), result('r2', big), result('r3', big), result('r4', big)]
    const { map, totalChars } = getToolResults('t2', entries, 1)
    expect(totalChars).toBeLessThanOrEqual(CAP)
    // The newest results survive; the oldest are gone.
    expect(map?.has('r4')).toBe(true)
    expect(map?.has('r3')).toBe(true)
    expect(map?.has('r0')).toBe(false)
  })

  it('caps on the incremental append path too, not only a full rebuild', () => {
    dropToolResults('t3')
    const big = 6_000_000
    let entries: JsonlEntryData[] = [result('r0', big), result('r1', big)]
    getToolResults('t3', entries, 1) // 12M — under cap, cached
    // Append more via the fast path (same prefix objects), pushing over the cap.
    entries = [...entries, result('r2', big), result('r3', big), result('r4', big)]
    const { map, totalChars } = getToolResults('t3', entries, 2)
    expect(totalChars).toBeLessThanOrEqual(CAP)
    expect(map?.has('r4')).toBe(true)
    expect(map?.has('r0')).toBe(false) // oldest dropped on the append path
  })

  it('accounts for shared media on append, replacement and eviction without counting the array length', () => {
    const picture = (data: string): JsonlEntryData => ({
      type: 'user', uuid: 'media', message: { role: 'user', content: [
        { type: 'tool_result', tool_use_id: 'pic', content: [
          { type: 'text', text: 'caption' },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data } },
        ] },
      ] },
    })
    const entries = [result('first', CAP - 10)]
    getToolResults('media', entries, 1)
    entries.push(picture('abcd'))
    const { map, totalChars } = getToolResults('media', entries, 2)
    expect(map?.has('first')).toBe(false)
    expect(totalChars).toBe(11)
    entries.push(picture('abcdefgh'))
    expect(getToolResults('media', entries, 3).totalChars).toBe(15)
    entries.push(result('last', CAP))
    expect(getToolResults('media', entries, 4).totalChars).toBe(CAP)
    expect(map?.has('pic')).toBe(false)
    dropToolResults('media')
  })

  it('a single result under the cap is always kept in full', () => {
    dropToolResults('t4')
    const { map } = getToolResults('t4', [result('solo', 10_000_000)], 1)
    expect(map?.get('solo')?.content.length).toBe(10_000_000)
  })
})
