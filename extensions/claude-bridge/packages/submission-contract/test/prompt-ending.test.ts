// The CLI's record of a prompt that ended before the model was called: what it
// says of every kind of end, and which message it answers.
import { expect, it } from 'vitest'
import {
  STOPPED_BEFORE_RUN,
  matchSubmissionQueue,
  promptEnding,
  promptEndingText,
  promptRefusal,
  settleFromTranscript,
} from '@kamin/bridge-submissions'
import { blockedPrompt, stoppedPrompt, unquotedEnding } from '@kamin/bridge-submissions/fixtures'

const AT = Date.parse('2026-12-27T10:00:00Z')
const send = (id: string, content: string, notBefore = AT) => ({ id, content, afterOrd: -1, enqueuedAt: 0, notBefore })
const stored = (uuid: string, content: string, at = AT) =>
  ({ type: 'user', uuid, timestamp: new Date(at).toISOString(), message: { content } })

it.each([false, true])('reads the refusal a hook gave, not the command line around it (json: %s)', (json) => {
  expect(promptEnding(blockedPrompt('one\ntwo', 'r', AT, json))).toEqual({
    kept: false,
    kind: 'blocked_by_hook',
    reason: 'Refused by the test hook',
    prompt: 'one\ntwo',
  })
})

it('takes whether the message stayed from the record, never from the kind', () => {
  const stopped = promptEnding(stoppedPrompt('s', AT))!
  expect(stopped).toEqual({ kept: true, kind: 'stopped_by_hook', reason: 'Stopped by the test hook' })
  expect(promptEndingText(stopped)).toContain('stays in the chat')
  const row = blockedPrompt('x', 'r', AT)
  row.promptSubmitEnding.promptKept = true
  expect(promptEnding(row)).toMatchObject({ kept: true, kind: 'blocked_by_hook' })
})

it.each([
  [{ kind: 'blocked_by_hook', reason: 'Because.' }, 'Not sent: a hook blocked it. Because.'],
  [{ kind: 'stopped_by_hook' }, 'Not sent: a hook stopped it.'],
  [{ kind: 'dropped_by_hook' }, 'Not sent: a plugin dropped it.'],
  [{ kind: 'dropped_by_hook', reason: STOPPED_BEFORE_RUN }, 'Not sent: you stopped it before it ran.'],
  [{ kind: 'not_passed_on' }, 'Not sent: a plugin answered it and did not pass it on.'],
  [{ kind: 'no_verdict' }, 'Not sent: its hooks gave no answer.'],
  [{ kind: 'no_verdict', noVerdictKind: 'interrupted' }, 'Not sent: it was interrupted before its hooks answered.'],
  [{ kind: 'no_verdict', noVerdictKind: 'hook_failed', reason: 'exit 1' }, 'Not sent: its hook failed. exit 1'],
  [{ kind: 'no_verdict', noVerdictKind: 'hook_timed_out' }, 'Not sent: its hook did not answer in time.'],
  [{ kind: 'no_verdict', noVerdictKind: 'of a later CLI' }, 'Not sent: its hooks gave no answer.'],
  // A kind this build does not know counts as absent, and so does the reason beside it.
  [{ kind: 'of a later CLI', reason: 'unknown' }, 'Not sent: it ended before the model was called.'],
  [{ kind: 'constructor' }, 'Not sent: it ended before the model was called.'],
])('says why a message was not sent: %j', (end, text) => {
  expect(promptRefusal(promptEnding(unquotedEnding('e', AT, end))!)).toBe(text)
})

it('leaves out reports nobody typed, child agents and rows without the mark', () => {
  expect(promptEnding({ ...blockedPrompt('x', 'r', AT), level: 'notice' })).toBeUndefined()
  expect(promptEnding({ ...blockedPrompt('x', 'r', AT), agentId: 'child' })).toBeUndefined()
  expect(promptEnding({ type: 'system', level: 'warning', content: 'x' })).toBeUndefined()
})

it('quotes nothing when the text is not the one the offsets were counted in', () => {
  const row = blockedPrompt('the message', 'r', AT)
  expect(promptEnding({ ...row, content: `${row.content}!` })).not.toHaveProperty('prompt')
})

it('gives each of two equal messages its own answer, in either order', () => {
  const sends = [send('a', 'same'), send('b', 'same')]
  const refusedFirst = matchSubmissionQueue(sends, [blockedPrompt('same', 'r', AT), stored('u', 'same')])
  expect(refusedFirst.map(({ item, ended }) => [item.id, !!ended])).toEqual([['a', true], ['b', false]])
  const storedFirst = matchSubmissionQueue(sends, [stored('u', 'same'), blockedPrompt('same', 'r', AT)])
  expect(storedFirst.map(({ item, ended }) => [item.id, !!ended])).toEqual([['a', false], ['b', true]])
})

it('does not answer a message sent again with the refusal of the first one', () => {
  const again = [send('again', 'same', AT + 10_000)]
  expect(matchSubmissionQueue(again, [blockedPrompt('same', 'r', AT)])).toEqual([])
  const rows = [blockedPrompt('same', 'r', AT), stored('u', 'same', AT + 11_000)]
  expect(matchSubmissionQueue(again, rows).map(({ entry }) => entry.uuid)).toEqual(['u'])
})

it('confirms a message that stayed by its own row alone', () => {
  const rows = [stored('u', 'kept'), stoppedPrompt('s', AT + 1000)]
  expect(matchSubmissionQueue([send('m', 'kept')], rows)).toMatchObject([{ entry: { uuid: 'u' } }])
})

it('never lets a page call a refused message delivered: its host gives it back', () => {
  const lost = [{ id: 'm', text: 'x', state: 'uncertain' as const, createdAt: AT }]
  expect(settleFromTranscript(lost, [blockedPrompt('x', 'r', AT)])).toEqual({ list: lost, settled: [] })
})
