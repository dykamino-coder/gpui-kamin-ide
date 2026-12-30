import { describe, expect, it } from 'vitest'
import { conversationRecordKind } from '../session/conversation-records.js'
import { appendInOrder, insertInOrder, minimumOrdinal, orderEntries } from '../session/order-entries.js'
import { mergeRows } from '../view/answers/merge-rows.js'
import { answerIndex } from '../view/answers/answer-index.js'
import type { ChatRow } from '../view/chat-row.js'

function row(n: number, parent = n - 1): ChatRow {
  return {
    type: 'assistant', uuid: 'u' + n, parentUuid: 'u' + parent, _pos: n, _ord: -n,
    message: { id: 'a' + n, content: [{ type: 'text', text: String(n) }] },
  }
}

describe('filling an interval before the resident tail', () => {
  it('moves only the tail and keeps the answer index current over successive deliveries', () => {
    const seen = { uuids: new Set<string>(), keys: new Set<string>() }
    let held: ChatRow[] = []
    for (const batch of [[row(5), row(6)], [row(1)], [row(2), row(3)], [row(4)], [row(7)]]) {
      const merged = mergeRows(held, batch, { seen, older: false, onRepeat: () => {} })!
      expect(merged.rows).toEqual(orderEntries(held.concat(batch)))
      if (batch[0]!._pos === 4) expect(merged.from).toBe(3)
      held = merged.rows
      const index = answerIndex(held)
      held.forEach((entry, i) => expect(index.get(entry.message!.id!)).toBe(i))
    }
    expect(minimumOrdinal(held)).toBe(-7)
    expect(appendInOrder(held, held.concat(row(8)), () => true)).toBe(true)
  })

  it('preserves the original copy for a parent after its child, a tie or a mixed scale', () => {
    const held = orderEntries([row(1, 3), row(5)])
    for (const run of [[row(3)], [row(2, 5)], [row(1)], [row(2), row(5)], [row(2), { type: 'user' }]]) {
      const copy = held.concat(run)
      expect(insertInOrder(held, copy, id => copy.some(e => e.uuid === id))).toBeUndefined()
      expect(copy).toEqual(held.concat(run))
    }
  })

  it('agrees with full parent ordering through gaps, missing parents and late branches', () => {
    for (let seed = 1; seed <= 70; seed++) {
      let held = orderEntries([row(1), row(80)])
      for (let n = 2; n < 80; n += 3) {
        const run = [row(n), row(n + 1, (n * seed) % 83), row(n + 2)]
        const copy = held.concat(run)
        const expected = orderEntries(copy.slice())
        const at = insertInOrder(held, copy, id => copy.some(e => e.uuid === id))
        if (at === undefined) expect(copy).toEqual(held.concat(run))
        else expect(copy).toEqual(expected)
        held = at === undefined ? expected : copy
      }
    }
  })
})

it('checks the text, role and provenance even when an object and its uuid survive an edit', () => {
  const block = { type: 'text', text: 'answer' }
  const record = { type: 'assistant', uuid: 'stable', isMeta: false, message: { content: [block] } }
  expect(conversationRecordKind(record)).toBe('assistant')
  block.text = '<task-notification>new'
  expect(conversationRecordKind(record)).toBe('task')
  block.text = 'answer'
  record.type = 'user'
  expect(conversationRecordKind(record)).toBe('human')
  record.isMeta = true
  expect(conversationRecordKind(record)).toBe('system')
  block.type = 'tool_result'
  expect(conversationRecordKind(record)).toBe('tool')
  expect(conversationRecordKind({ ...record, isMeta: false, message: { content: 'new' } })).toBe('human')
})
