import { afterEach, expect, it } from 'vitest'
import { rowOwnersNeeded, spentReceipt, type SubmissionUpdate } from '@kamin/bridge-submissions'
import { forgetSubmissions, noteSubmissionRows, pendingSubmissionRows, receiveSubmission, submissions } from './submissions'
import { jsonlEntriesByTab } from './jsonl'
import { localQueue } from './queue'
import type { JsonlEntryData } from '../types/jsonl'

// A host leaves out of a page's first state the messages that are over and draw
// nothing. A page that never hears of them must look the same.

const tab = 'spent'
afterEach(() => {
  forgetSubmissions(tab)
  localQueue.value = new Map()
  jsonlEntriesByTab.value = new Map()
})

const row = (uuid: string, text: string, ord: number, at: string): JsonlEntryData =>
  ({ type: 'user', uuid, _ord: ord, timestamp: at, message: { role: 'user', content: text } }) as JsonlEntryData

/** What the page shows of the receipts: its own rows, the caption of each row,
 *  the queue. `late`: the rows come after the receipts. */
function shown(receipts: SubmissionUpdate[], entries: JsonlEntryData[], late = false) {
  forgetSubmissions(tab)
  localQueue.value = new Map()
  jsonlEntriesByTab.value = new Map([[tab, late ? [] : entries]])
  for (const receipt of receipts) receiveSubmission(tab, { ...receipt, snapshot: true })
  if (late) {
    jsonlEntriesByTab.value = new Map([[tab, entries]])
    noteSubmissionRows(tab, entries)
  }
  const items = submissions.value.get(tab) ?? []
  const caption = (uuid?: string, id?: string) => {
    const item = items.find(each => each.id === id || (uuid !== undefined && each.uuid === uuid))
    const plain = !item || item.state === 'cancelled' || (item.state === 'read' && item.localResponse === undefined && !item.cutIn)
    return plain ? '' : `${item.state}:${item.localResponse ?? ''}:${!!item.cutIn}`
  }
  const rows = pendingSubmissionRows(entries, items)
  return {
    rows: rows.map(each => [each.uuid, each.message.content, caption(each.uuid, each.submissionId)]),
    captions: entries.map(each => caption(each.uuid, each.submissionId)),
    queue: (localQueue.value.get(tab) ?? []).map(item => item.id),
  }
}

it('a message that is over and left out changes nothing on a page that opens', () => {
  const entries = [row('u1', 'question', 1, '2026-12-27T00:00:01.000Z')]
  let left = 0
  for (const state of ['queued', 'sending', 'native', 'fallback', 'uncertain', 'read', 'cancelled'] as const)
    for (const uuid of [undefined, 'u1', 'older'])
      for (const extra of [{}, { committed: true }, { rejected: true }, { cutIn: true, committed: true }, { localResponse: 'answer', committed: true },
        { fallbackQueue: { afterOrd: 0, enqueuedAt: 1, consumed: true } }, { fallbackQueue: { afterOrd: 0, enqueuedAt: 1, dismissed: true } }]) {
        const receipt: SubmissionUpdate = { id: 'm', text: 'question', state, createdAt: 1, ...(uuid ? { uuid } : {}), ...extra }
        if (state === 'fallback') expect(spentReceipt(receipt)).toBe(false)
        if (!spentReceipt(receipt)) continue
        left++
        expect(shown([receipt], entries), JSON.stringify(receipt)).toEqual(shown([], entries))
      }
  expect(left).toBeGreaterThan(20)
})

it('a finished message comes along while another one may be settled by the same text', () => {
  const at = Date.parse('2026-12-27T00:00:00.000Z')
  const first: SubmissionUpdate = { id: 'lost', text: 'go on', state: 'uncertain', createdAt: at }
  const second: SubmissionUpdate = { id: 'done', text: 'go on', state: 'read', uuid: 'u2', committed: true, createdAt: at + 60_000 }
  const entries = [row('u2', 'go on', 2, '2026-12-27T00:01:01.000Z')]
  expect(spentReceipt(second)).toBe(true)
  expect(rowOwnersNeeded([first, second])).toBe(true)
  expect(shown([first, second], entries, true).rows.map(([, , caption]) => caption)).toEqual(['uncertain::false'])
  // Without it the page would take the second message's row for the first one's.
  expect(shown([first], entries, true).rows).toEqual([])
})