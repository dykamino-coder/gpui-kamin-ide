import { expect, it } from 'vitest'
import { fromDigest } from '../engine/handoff-text'
import { TurnDigest } from '../engine/turn-digest'
import type { LogItem } from './log-read'
import { portableTurns } from './portable-turns'
import { prepareDelivery } from './prepare-delivery'

const source = { engine: 'antigravity' as const, target: 'codex' as const, model: null, conversationId: 'chat' }
const item = (uuid: string, content: string, offset = 0): LogItem => ({
  offset,
  end: offset + 100,
  entry: { type: 'user', uuid, engine: 'claude', sessionId: 'foreign', message: { role: 'user', content } } as never,
})

it('gives the last summary in place of the part that does not fit, unless a later one is loaded', () => {
  const summary = (n: number, offset: number) => {
    const row = item(`summary-${n}`, `SUMMARY_${n}`, offset)
    row.entry.isCompactSummary = true
    return row
  }
  const items = [
    item('old', 'x'.repeat(3000), 0),
    summary(1, 100),
    item('middle', 'y'.repeat(3000), 200),
    summary(2, 300),
    item('recent', 'w'.repeat(2000), 400),
    item('new', 'z'.repeat(2000), 500),
  ]
  const budget = (capacity: number) => ({
    tokens: 1,
    capacity,
    estimate: (v: unknown) => (typeof v === 'string' ? v.length : 0),
  })
  const newest = prepareDelivery(null, items, source, budget(3000))
  expect(newest.items.map((i) => i.entry.uuid)).toEqual(['new'])
  expect(newest.earlier).toContain('SUMMARY_2')
  expect(newest.earlier).not.toContain('SUMMARY_1')
  expect(newest.earlier).toContain('3 earlier messages')
  const more = prepareDelivery(null, items, source, budget(8000))
  expect(more.items.map((i) => i.entry.uuid)).toEqual(['summary-1', 'middle', 'summary-2', 'recent', 'new'])
  expect(more.earlier).not.toContain('SUMMARY_')
})

it('says where an engine compacted without a summary that can be read', () => {
  const boundary = item('boundary', '', 100)
  Object.assign(boundary.entry, { type: 'system', subtype: 'compact_boundary', engine: 'codex' })
  const [, note] = portableTurns([item('before', 'asked'), boundary, item('after', 'answered', 200)], 'claude')
  expect(note).toMatchObject({ meta: true, content: expect.stringContaining('ChatGPT compacted its context here') })
  expect(note!.content).toContain('Its summary is not available')
})

it('names every compaction without a summary in the part that is not loaded, and how to restore it', () => {
  const compacted = (uuid: string, timestamp: string, offset: number) => {
    const row = item(uuid, '', offset)
    Object.assign(row.entry, { type: 'system', subtype: 'compact_boundary', engine: 'codex', timestamp })
    return row
  }
  const summary = item('summary', 'READABLE', 100)
  summary.entry.isCompactSummary = true
  const items = [
    compacted('covered', '2026-12-01T00:00:00.000Z', 0),
    summary,
    item('old', 'x'.repeat(5000), 200),
    compacted('first', '2026-12-02T00:00:00.000Z', 300),
    compacted('second', '2026-12-03T00:00:00.000Z', 500),
    item('middle', 'y'.repeat(5000), 400),
    item('recent', 'z'.repeat(3000), 600),
  ]
  Object.assign(items[5]!.entry, { type: 'assistant' })
  const estimate = (v: unknown) => (typeof v === 'string' ? v.length : 0)
  const { items: kept, earlier } = prepareDelivery(null, items, source, { tokens: 1, capacity: 6000, estimate })
  expect(kept.map((i) => i.entry.uuid)).toEqual(['recent'])
  expect(earlier).toContain('READABLE')
  expect(earlier).toContain('compacted 2 time(s)')
  expect(earlier).toContain('ChatGPT 2 times from 2026-12-02T00:00:00.000Z to 2026-12-03T00:00:00.000Z')
  expect(earlier).toContain('restore a short summary')
  expect(earlier).toContain('project_session_outline (session_id: "chat")')
  // The summary was written after this one and speaks for it.
  expect(earlier).not.toContain('2026-12-01')

  const digest = new TurnDigest(4000)
  for (const { entry } of items) digest.add(entry)
  const text = fromDigest(TurnDigest.restore(digest.finish().snapshot()), source, 9000)!.text
  expect(text).toContain('compacted 2 time(s)')
  expect(text).toContain('READABLE')
})
