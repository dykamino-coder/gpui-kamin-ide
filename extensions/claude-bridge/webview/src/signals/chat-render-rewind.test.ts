// INC-2026-0047: what the chat shows after a rewind that crosses a compaction.
// Same method as chat-render-matrix.test.ts: one synthetic transcript through
// the real store, compared with what the Claude Code CLI resumes into.
import { beforeEach, describe, expect, it } from 'vitest'
import { appendJsonlEntries, clearJsonlEntries } from './jsonl'
import { activeTabId } from './tabs'
import { conversation, asPaged, asTaggedLive, rng, chunk, type Rec, type TranscriptBuilder } from './chat-audit/transcript'
import { chatView, cliView } from './chat-audit/views'
import type { JsonlEntryData } from '../types/jsonl'

let n = 0
let TAB = ''
beforeEach(() => {
  TAB = `rewind-${String(++n)}`
  activeTabId.value = TAB
  clearJsonlEntries(TAB)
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
])('a rewind %s shows the branch the CLI resumes into', (_name, build) => {
  it.each(Object.keys(DELIVERIES))('%s', (delivery) => { expectCli(build().recs, delivery) })
})

// KNOWN defect: the chat splits the file at the boundary by position
// (compact-segments.ts), so an abandoned boundary still starts the last
// segment: the abandoned rows stay and the kept messages before it are missing.
describe('a rewind to before the compaction', () => {
  it.fails.each(Object.keys(DELIVERIES))('shows the branch the CLI resumes into: %s', (delivery) => {
    expectCli(beforeCompaction().recs, delivery)
  })
})