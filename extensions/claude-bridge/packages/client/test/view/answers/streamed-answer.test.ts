// The sweeper decision logic behind the "answer streamed then vanished" fix.
//
// A streaming stub is dropped by the sweep once its TTL expires — but ONLY
// if a later turn superseded it. A tail stub that still carries streamed text is
// kept (its canonical merges when it finally arrives, which can lag well past the
// TTL on a busy session or a deferred CLI flush). These two predicates ARE that
// rule; the sweep is thin glue over them.
import { describe, it, expect } from 'vitest'
import { growAnswer, mergeRows, renewStubs, retireStubs, showSnapshot, stubHasContent, stubSuperseded, type ChatRow } from '../../../chat-view.js'

type Rec = ChatRow

const stub = (msgId: string, text: string): Rec =>
  ({ type: 'assistant', __streaming: true, message: { id: msgId, content: text ? [{ type: 'text', text }] : [] } } as unknown as Rec)
const committed = (msgId: string, text: string): Rec =>
  ({ type: 'assistant', message: { id: msgId, content: [{ type: 'text', text }] } } as unknown as Rec)
const user = (text: string): Rec =>
  ({ type: 'user', message: { content: [{ type: 'text', text }] } } as unknown as Rec)

describe('stubHasContent', () => {
  it('is true for a stub with non-empty text', () => {
    expect(stubHasContent(stub('m1', 'Hello world'))).toBe(true)
  })
  it('is true for a thinking-only stub', () => {
    expect(stubHasContent({ type: 'assistant', __streaming: true,
      message: { id: 'm', content: [{ type: 'thinking', thinking: 'hmm' }] } } as unknown as Rec)).toBe(true)
  })
  it('is false for an empty stub (block started, no delta yet)', () => {
    expect(stubHasContent(stub('m1', ''))).toBe(false)
    expect(stubHasContent({ type: 'assistant', __streaming: true,
      message: { id: 'm', content: [{ type: 'text', text: '   ' }] } } as unknown as Rec)).toBe(false)
  })
})

describe('stubSuperseded', () => {
  it('keeps a pending reply through internal rows in either storage order', () => {
    const pending = { ...stub('m1', 'partial'), __streamAnchorTs: 1 }
    for (const row of [{ ...user('system'), isMeta: true }, { ...user('agent'), isSidechain: true },
      { ...committed('child', 'reply'), isSidechain: true }, { ...user('summary'), isCompactSummary: true },
      { type: 'user', message: { content: [{ type: 'tool_result' }] } } as Rec]) {
      const later = { ...row, timestamp: '2026-12-14T00:00:00Z' }
      expect(stubSuperseded([pending, later], 0)).toBe(false)
      expect(stubSuperseded([later, pending], 1)).toBe(false)
    }
  })

  it('a tail stub is NOT superseded — nothing follows it', () => {
    const entries = [user('hi'), stub('m1', 'streaming answer…')]
    expect(stubSuperseded(entries, 1)).toBe(false)
  })

  it('is superseded by a LATER committed assistant with a different msgId (API retry)', () => {
    const entries = [user('hi'), stub('m1', 'partial'), committed('m2', 'the real retried answer')]
    expect(stubSuperseded(entries, 1)).toBe(true)
  })

  it('is NOT superseded by a later committed entry sharing its OWN msgId (its canonical)', () => {
    // Its own canonical arriving as a separate line is a merge target, not a
    // successor — must not count as supersession or the merge race would sweep it.
    const entries = [user('hi'), stub('m1', 'partial'), committed('m1', 'full')]
    expect(stubSuperseded(entries, 1)).toBe(false)
  })

  it('is superseded by a later USER entry (a new turn began)', () => {
    const entries = [user('hi'), stub('m1', 'partial'), user('next question')]
    expect(stubSuperseded(entries, 1)).toBe(true)
  })

  it('is NOT superseded by a later STREAMING stub (same in-flight turn burst)', () => {
    const entries = [user('hi'), stub('m1', 'partial'), stub('m1', 'partial more')]
    expect(stubSuperseded(entries, 1)).toBe(false)
  })
})

describe('an answer on screen while it streams', () => {
  const textOf = (rows: readonly Rec[] | undefined, i: number) => (rows?.[i]?.message?.content as Array<{ text?: string }>)[0]?.text
  const seen = () => ({ seen: { uuids: new Set<string>(), keys: new Set<string>() }, older: false, onRepeat: () => {} })

  it('grows by deltas between snapshots, and gives only the grown answer a new object', () => {
    const held = [user('hi'), stub('m0', 'other')]
    const shown = showSnapshot(held, stub('m1', 'Hel'), 1000)!
    expect(shown.from).toBe(Infinity)
    expect(growAnswer(shown.rows, { msgId: 'm1', blockIdx: 0, appendText: 'lo', kind: 'text' })).toBe(true)
    const renewed = renewStubs(shown.rows, new Set(['m1']), 2000)!
    expect(textOf(renewed, 2)).toBe('Hello')
    expect(renewed[2]).not.toBe(shown.rows[2])
    expect(renewed.slice(0, 2)).toEqual(shown.rows.slice(0, 2))
    expect(renewed[1]).toBe(shown.rows[1])
    expect(growAnswer(renewed, { msgId: 'gone', blockIdx: 0, appendText: 'x', kind: 'text' })).toBe(false)
  })

  it('gives way to its stored row, which a late snapshot does not replace', () => {
    const { rows } = showSnapshot([], stub('m1', 'Hello'), 1000)!
    const merged = mergeRows(rows, [{ ...committed('m1', 'Hello.'), uuid: 'a' } as Rec], seen())!
    expect(merged.rows).toHaveLength(1)
    expect(textOf(merged.rows, 0)).toBe('Hello.')
    expect(showSnapshot(merged.rows, stub('m1', 'Hel'), 2000)).toBeUndefined()
  })

  it('is retired only when a later turn superseded it', () => {
    const { rows } = showSnapshot([], stub('m1', 'partial'), 0)!
    const late = 10 * 60_000
    expect(retireStubs(rows, 1)).toEqual({ streaming: true, stalled: false })
    expect(retireStubs(rows, late)).toEqual({ streaming: false, stalled: true })
    const reasons: string[] = []
    const { kept } = retireStubs([...rows, committed('m2', 'retried')], late, (reason) => reasons.push(reason))
    expect(kept?.map((row) => row.message?.id)).toEqual(['m2'])
    expect(reasons).toEqual(['orphan-stub-superseded'])
  })
})
