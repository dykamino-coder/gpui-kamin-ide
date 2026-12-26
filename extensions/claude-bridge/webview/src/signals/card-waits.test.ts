import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cardWaits, forgetCardWaits } from './card-waits'
import { activeWidgets, markAnswered, reopenQuestion, settleQuestion, showQuestion } from './widgets'
import { elicitationCard, permissionCard } from './question-cards.test-support'

const at = (s: number) => Date.UTC(2026, 11, 24, 12, 0, s)
const clock = (s: number) => vi.setSystemTime(at(s))
const ask = (tab: string, id: string, askedAt?: number) =>
  showQuestion(tab, 'permission', id, permissionCard(tab, id, askedAt === undefined ? {} : { askedAt }))

beforeEach(() => { vi.useFakeTimers(); clock(0) })
afterEach(() => { activeWidgets.value = []; forgetCardWaits('a'); forgetCardWaits('b'); vi.useRealTimers() })

it('a card waits from the moment it was asked, also on a page that opened later', () => {
  clock(60)
  ask('a', 'one', at(5))
  expect(cardWaits.value.get('a')).toEqual({ since: at(5), spans: [] })
  clock(100)
  markAnswered('a', 'permission', 'one')
  expect(cardWaits.value.get('a')).toEqual({ spans: [[at(5), at(100)]] })
  // Its receipt changes nothing: the wait is over since the answer.
  const kept = cardWaits.value
  settleQuestion('a', 'one', 'permission')
  expect(cardWaits.value).toBe(kept)
})

it('a sender that names no time is timed here, and a resend keeps that time', () => {
  ask('a', 'one')
  clock(30)
  showQuestion('a', 'permission', 'one', permissionCard('a', 'one', { input: { command: 'changed' } }))
  expect(cardWaits.value.get('a')?.since).toBe(at(0))
})

it('two cards of one chat are one wait until the last is answered; another chat is separate', () => {
  ask('a', 'one', at(0))
  clock(10)
  ask('a', 'two', at(10))
  ask('b', 'three', at(10))
  clock(20)
  settleQuestion('a', 'one', 'permission')
  expect(cardWaits.value.get('a')).toEqual({ since: at(10), spans: [[at(0), at(20)]] })
  clock(30)
  settleQuestion('a', 'two', 'permission')
  expect(cardWaits.value.get('a')).toEqual({ spans: [[at(0), at(20)], [at(10), at(30)]] })
  expect(cardWaits.value.get('b')).toEqual({ since: at(10), spans: [] })
})

it('an answer that did not arrive leaves the card waiting since it was asked', () => {
  showQuestion('a', 'elicitation', 'one', elicitationCard('a', 'one', { askedAt: at(0) }))
  clock(10)
  markAnswered('a', 'elicitation', 'one')
  clock(12)
  reopenQuestion('a', 'elicitation', 'one')
  expect(cardWaits.value.get('a')?.since).toBe(at(0))
})
