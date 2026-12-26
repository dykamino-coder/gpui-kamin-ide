// The history rules the hosts and views share: the transition a view is in
// (which page settles it, its timeout), the open question cards a host keeps
// for every page, and the bounded index of transcript rows that settled a
// submission.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { QuestionLedger, uniqueQuestionOwner } from '../session/question-ledger.js'
import { RangeTransitions, type RangeTransition } from '../session/range-transitions.js'
import { boundClaims, MAX_CLAIM_ROWS, MAX_CLAIM_TABS, TranscriptClaims } from '../session/transcript-claims.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

type Target = { kind: 'segment'; fromTs: string; toTs: string } | { kind: 'current' }

it('a transition settles only on the page of its own range, or expires', () => {
  const published: Array<ReadonlyMap<string, RangeTransition<Target>>> = []
  const transitions = new RangeTransitions<Target>((all) => published.push(all), (t) => (t.kind === 'segment' ? t : undefined))
  const expired: number[] = []
  const nav = transitions.begin('tab', { kind: 'segment', fromTs: 'a', toTs: 'b' }, 1000, (t) => expired.push(t.id))
  expect(transitions.settle('tab', 'x', 'y')).toBe(false) // a late page of another range
  expect(transitions.get('tab')).toMatchObject({ id: nav.id, status: 'loading' })
  expect(transitions.settle('tab', 'a', 'b')).toBe(true)
  expect(transitions.get('tab')).toBeUndefined()
  vi.advanceTimersByTime(1000)
  expect(expired).toEqual([]) // settled: its timer is gone

  const again = transitions.begin('tab', { kind: 'current' }, 500, (t) => expired.push(t.id))
  expect(transitions.settle('tab', 'a', 'b')).toBe(false) // the current segment has no range
  vi.advanceTimersByTime(500)
  expect(expired).toEqual([again.id])
  transitions.fail('tab', { kind: 'current' }, 'refused')
  expect(transitions.get('tab')).toMatchObject({ status: 'failed', reason: 'refused', target: { kind: 'current' } })
  expect(new Set(published).size).toBe(published.length) // every change is a new map
})

it('the question ledger keeps a card until its receipt and takes one answer', () => {
  const resolved: string[] = []
  const ledger = new QuestionLedger((requestId, tabId, kind) => resolved.push(`${kind}:${tabId}:${requestId}`))
  ledger.observe('permission-request', ['t1', { requestId: 'r1' }])
  ledger.observe('permission-request', ['t2', { requestId: 'r1' }]) // the same id in another session
  expect(ledger.open()).toHaveLength(2)
  expect(ledger.answer('permission-response', ['r1', 'allow', 't1'])).toBe(true)
  expect(ledger.answer('permission-response', ['r1', 'allow', 't1'])).toBe(false) // repeated
  expect(ledger.open().map((frame) => frame.args[0])).toEqual(['t2'])
  // Without a tab (an older client) an id two sessions share is ambiguous: refused.
  expect(ledger.answer('permission-response', ['r1', 'allow'])).toBe(false)
  expect(ledger.answer('permission-response', ['r1', 'allow', 't2'])).toBe(true)
  expect(ledger.open()).toHaveLength(0)
  ledger.observe('permission-resolved', ['t1', { requestId: 'r1' }])
  expect(resolved).toEqual(['permission-request:t1:r1'])
  // An answer its chat did not take reopens the card.
  ledger.observe('ask-user-question', ['t3', { requestId: 'q' }])
  ledger.answer('ask-user-response', ['q', {}, 't3'])
  ledger.observe('question-undelivered', ['t3', { requestId: 'q', kind: 'askUser' }])
  expect(ledger.open().map((frame) => frame.channel)).toEqual(['ask-user-question'])
  ledger.forgetTab('t3')
  ledger.forgetSessions()
  expect(resolved).toEqual(['permission-request:t1:r1', 'ask-user-question:t3:q', 'permission-request:t2:r1'])
  expect(uniqueQuestionOwner([1, 2, 3], (n) => n > 1)).toBeUndefined()
})

it('the claims index keeps the newest tabs and shares the rows among long chats', () => {
  const claims = new TranscriptClaims()
  for (let i = 0; i <= MAX_CLAIM_TABS; i++) claims.rememberIdentities(`tab${i}`, [`row${i}`])
  expect(claims.size).toBe(MAX_CLAIM_TABS)
  expect(claims.has('tab0')).toBe(false)
  const long = Array.from({ length: MAX_CLAIM_ROWS }, (_, i) => `r${i}`)
  const bounded = boundClaims([['short', ['s1', 's2']], ['long', long]])
  expect(bounded[0]![1]).toEqual(['s1', 's2']) // short histories stay whole
  expect(bounded[1]![1]).toHaveLength(MAX_CLAIM_ROWS - 2)
  expect(bounded[1]![1].at(-1)).toBe(long.at(-1)) // the oldest matches go first
})
