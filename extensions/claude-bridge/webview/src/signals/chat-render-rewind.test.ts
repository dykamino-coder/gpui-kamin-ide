// INC-2026-0047: what the chat shows after a rewind that crosses a compaction.
// Same method as chat-render-matrix.test.ts: one synthetic transcript through
// the real store, compared with what the Claude Code CLI resumes into.
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { appendJsonlEntries, clearJsonlEntries, prependJsonlEntries } from './jsonl'
import { activeTabId } from './tabs'
import { compactSegments, displaySegments, setActiveSegment } from './compact-segments'
import { dropSegmentIndex, setSegmentIndex, type SegmentIndex } from './all-segments'
import { conversation, asPaged, asTaggedLive, rng, chunk, type Rec, type TranscriptBuilder } from './chat-audit/transcript'
import { chatView, cliView } from './chat-audit/views'
import type { JsonlEntryData } from '../types/jsonl'

let n = 0
let TAB = ''
beforeEach(() => {
  TAB = `rewind-${String(++n)}`
  activeTabId.value = TAB
  clearJsonlEntries(TAB)
  dropSegmentIndex(TAB)
})

const turn = (b: TranscriptBuilder, label: string): void => { b.user(`${label} question`); b.say(`${label} answer`) }

/** Rewind to before the compaction: the boundary and all after it are abandoned. */
function beforeCompaction(): TranscriptBuilder {
  const b = conversation(3, 'rw-before')
  const fork = b.parent!
  turn(b, 'abandoned')
  b.compact('summary that is no longer part of the chat')
  turn(b, 'abandoned after the compaction')
  b.rewindTo(fork)
  turn(b, 'kept')
  return b
}

/** Rewind to a message after the compaction: the boundary stays. */
function afterCompaction(): TranscriptBuilder {
  const b = conversation(3, 'rw-after')
  b.compact('summary of the first part')
  turn(b, 'second part')
  const fork = b.parent!
  turn(b, 'abandoned')
  b.rewindTo(fork)
  turn(b, 'kept')
  return b
}

/** Rewind, then compact the branch that was kept. */
function compactedAfterRewind(): TranscriptBuilder {
  const b = conversation(3, 'rw-then')
  const fork = b.parent!
  turn(b, 'abandoned')
  b.rewindTo(fork)
  turn(b, 'kept')
  b.compact('summary of the kept branch')
  turn(b, 'after the compaction')
  return b
}

const DELIVERIES: Record<string, (recs: readonly Rec[]) => JsonlEntryData[][]> = {
  'a paged replay': (recs) => [asPaged(recs)],
  'live chunks': (recs) => chunk(asTaggedLive(recs), rng(21), 3),
  'a replay on top of the live rows': (recs) => [asTaggedLive(recs), asPaged(recs)],
}

const expectCli = (recs: readonly Rec[], delivery: string): void => {
  for (const batch of DELIVERIES[delivery]!(recs)) appendJsonlEntries(TAB, batch)
  expect(cliView(recs).at(-1)).toMatch(/^A:(kept|after the compaction) answer$/)
  expect(chatView(TAB).all).toEqual(cliView(recs))
}

describe.each([
  ['to a message after the compaction', afterCompaction],
  ['before a compaction', compactedAfterRewind],
  ['to a message before the compaction', beforeCompaction],
])('a rewind %s shows the branch the CLI resumes into', (_name, build) => {
  it.each(Object.keys(DELIVERIES))('%s', (delivery) => { expectCli(build().recs, delivery) })
})

/** A journal of Claude Code 2.1.354 (packages/client/test/branch-segments.test.ts). */
const recorded = (name: string): Rec[] => {
  let pos = 0
  const file = new URL(`../../../packages/client/test/fixtures/claude-rewind/${name}.jsonl`, import.meta.url)
  return readFileSync(file, 'utf8').trim().split('\n').map((line) => ({ ...(JSON.parse(line) as Rec), _pos: (pos += line.length + 1) }))
}
/** The messages in view, without the CLI's own command rows. */
const said = (): string[] => chatView(TAB).all.filter((line) => !line.startsWith('U:<'))

// What the model still knew in the recorded run after the last message.
describe.each([
  ['before', ['U:say alpha', 'A:reply-none', 'U:say delta', 'A:reply-delta']],
  ['first', ['U:say delta', 'A:reply-none']],
  ['again', ['U:say alpha', 'A:reply-none', 'U:say echo', 'A:reply-echo']],
  ['then-compact', ['U:say echo', 'A:reply-none']],
  ['compact-command', ['U:say delta', 'A:reply-none']],
  ['auto', ['A:reply-none', 'U:say echo', 'A:reply-none']],
  ['auto-rewind', ['U:say alpha', 'A:reply-none', 'U:say echo', 'A:reply-echo']],
  ['summarize-from', ['U:say bravo', 'A:reply-bravo', 'U:say delta', 'A:reply-delta']],
  ['summarize-to', ['U:say delta', 'A:reply-none', 'U:say echo', 'A:reply-echo']],
  ['rewind-compact', ['U:say echo', 'A:reply-none'], ['U:say alpha', 'A:reply-none']],
  ['command-compact', ['U:say delta', 'A:reply-none'], ['U:say alpha', 'A:reply-none', 'U:say bravo', 'A:reply-bravo']],
  ['tail-compact', ['U:say echo', 'A:reply-none'], ['U:say alpha', 'A:reply-none', 'U:say bravo', 'A:reply-bravo']],
  ['rewind-summarize-to', ['U:say delta', 'A:reply-none'], ['U:say alpha', 'A:reply-none', 'U:say bravo', 'A:reply-bravo']],
  ['compact-branch-compact', [], ['U:say alpha', 'A:reply-alpha', 'U:say bravo']],
] as [string, string[], string[]?][])('recorded %s', (name, shown, first) => {
  it.each(Object.keys(DELIVERIES))('%s', (delivery) => {
    for (const batch of DELIVERIES[delivery]!(recorded(name))) appendJsonlEntries(TAB, batch)
    expect(said()).toEqual(shown)
    if (!first) return
    // The oldest part, opened from the strip.
    setActiveSegment(0)
    expect(said()).toEqual(first)
  })
})

describe('when the page holds only the newest rows', () => {
  const rows = beforeCompaction().recs
  const at = (text: string): number => rows.findIndex((r) => r.message?.content === text)
  const pos = (text: string): number => rows[at(text)]!._pos!
  const index: SegmentIndex = { boundaries: [], counts: [8], left: [[pos('abandoned question'), pos('kept question')]] }

  it('takes the server index for a rewind to a row it has not loaded', () => {
    // The message it returned to is older than the page, and so is the compaction.
    appendJsonlEntries(TAB, asPaged(rows.slice(at('abandoned after the compaction question'))))
    expect(chatView(TAB).all).toHaveLength(4)
    setSegmentIndex(TAB, index)
    expect(chatView(TAB).all).toEqual(['U:kept question', 'A:kept answer'])
    expect(displaySegments.value).toHaveLength(1)
    // The older page arrives: nothing left comes back.
    prependJsonlEntries(TAB, asPaged(rows.slice(0, at('abandoned after the compaction question'))))
    expect(chatView(TAB).all).toEqual(cliView(rows))
  })

  it('hides the left answer while the new message has none yet', () => {
    setSegmentIndex(TAB, index)
    appendJsonlEntries(TAB, asPaged(rows.slice(at('abandoned question'), at('kept question') + 1)))
    expect(chatView(TAB).all).toEqual(['U:kept question'])
  })
})

it('counts only the messages of the branch the chat stands on', () => {
  const rows = asPaged(compactedAfterRewind().recs)
  const left = asPaged(beforeCompaction().recs)
  appendJsonlEntries(TAB, rows)
  expect(compactSegments.value.map((s) => s.visibleCount)).toEqual([8, 2])
  clearJsonlEntries(TAB)
  // Row by row and at once give the same.
  appendJsonlEntries(TAB, left)
  const once = compactSegments.value
  expect(once.map((s) => s.visibleCount)).toEqual([8])
  clearJsonlEntries(TAB)
  for (const row of left) { appendJsonlEntries(TAB, [row]); void compactSegments.value }
  expect(compactSegments.value).toEqual(once)
  // Part by part of one answer, which the store folds into one row.
  const parts = beforeCompaction()
  parts.assistant([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }, { type: 'text', text: 'c' }])
  parts.user('next')
  clearJsonlEntries(TAB)
  for (const row of asPaged(parts.recs)) { appendJsonlEntries(TAB, [row]); void compactSegments.value }
  expect(compactSegments.value.map((s) => s.visibleCount)).toEqual([10])
})
