import { expect, it } from 'vitest'
import { mergeSubmissionRows, pendingSubmissionRows, type PendingSubmission } from '../transcript.js'

function send(id: string, fields: Partial<PendingSubmission> = {}): PendingSubmission {
  return Object.freeze({
    id, text: id, state: 'read' as const, engine: 'codex',
    originatedHere: true, timestamp: '2026-12-22T00:00:00Z', ...fields,
  })
}

function row(_ord: number, content: string, uuid: string) {
  return Object.freeze({ type: 'user', _ord, uuid, engine: 'codex', message: { role: 'user', content } })
}

it('reserves UUIDs and previously matched rows before matching repeated text', () => {
  const entries = [row(1, 'same', 'a'), row(2, 'same', 'b')]
  const items = [
    send('same'), send('one', { uuid: 'a' }), send('two', { committed: true, matchedRow: 'uuid:b' }),
  ]
  expect(pendingSubmissionRows(entries, items).map(r => r.uuid)).toEqual(['same'])
  expect(pendingSubmissionRows([...entries, row(3, 'same', 'c')], items)).toEqual([])
})

it('follows host queue order for text fallback but respects explicit IDs in any order', () => {
  const entries = [row(1, 'second', 'b'), row(2, 'first', 'a')]
  const items = [send('first'), send('second')]
  expect(pendingSubmissionRows(entries, items).map(r => r.uuid)).toEqual(['second'])
  expect(pendingSubmissionRows([{ ...entries[0]!, submissionId: 'second' }, entries[1]!], items)).toEqual([])
})

it('does not hide a send behind a different engine or a row below its watermark', () => {
  const entries = [row(1, 'first', 'a'), row(2, 'second', 'b')]
  expect(pendingSubmissionRows(entries, [
    send('first', { afterOrd: 1 }), send('second', { uuid: 'b', engine: 'claude' }),
  ]).map(r => r.uuid)).toEqual(['first', 'b'])
})

it('places an idle send before streaming and leaves queued messages after it without mutating inputs', () => {
  const items = [send('idle', { state: 'queued', sentWhileReady: true, afterOrd: 3 }),
    send('later', { state: 'queued' }), send('gone', { state: 'cancelled' }), send('other', { state: 'fallback' })]
  const pending = Object.freeze(pendingSubmissionRows([], Object.freeze(items)))
  const committed = [{ uuid: 'previous', _ord: 3 }, { uuid: 'answer', __streaming: true }]
  Object.freeze(committed)
  expect(mergeSubmissionRows(committed, pending).map(r => r.uuid)).toEqual(['previous', 'idle', 'answer', 'later'])
  expect(mergeSubmissionRows(committed, [])).toBe(committed)
})

it('retains both sides of a local response even after delivery', () => {
  const result = pendingSubmissionRows([], [send('/help', { committed: true, localResponse: 'help text' })])
  expect(result.map(r => [r.type, r.localCommand, r.message.content])).toEqual([
    ['user', true, '/help'], ['assistant', true, 'help text'],
  ])
})
